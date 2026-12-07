// These tests run in their own file, so V8 has not optimized the scheduler's run loop yet.
// Optimized code drops unused locals from a suspended async function, which hides leaks of those locals.
import { promiseHooks } from "node:v8";
import { test } from "vitest";
import { TaskPriority, TaskScheduler } from "./Task.js";

/**
 * Runs a few macrotasks and garbage collections, so objects that are no longer reachable get collected.
 * Throws when a control object that was never reachable survives.
 */
async function collectGarbage(): Promise<void> {
	if (typeof gc !== "function") {
		throw new Error("gc() is not exposed. Run the tests with --expose-gc.");
	}
	const control = new WeakRef(new Uint8Array(1024));
	for (let i = 0; i < 5; i++) {
		await new Promise((resolve) => setImmediate(resolve));
		await new Promise((resolve) => setTimeout(resolve, 0));
		gc();
	}
	if (control.deref() !== undefined) {
		throw new Error(
			"The garbage collector did not collect the control object",
		);
	}
}

/** Queues a task that returns a buffer and drops the result. Returns a weak reference to the buffer. */
async function queueTaskReturningBuffer(
	scheduler: TaskScheduler,
): Promise<WeakRef<Uint8Array>> {
	let ref: WeakRef<Uint8Array> | undefined;
	await scheduler.queueTask({
		priority: TaskPriority.Normal,
		task: async function* () {
			const buffer = new Uint8Array(1024 * 1024);
			ref = new WeakRef(buffer);
			return buffer;
		},
	});
	return ref!;
}

/** Queues a task whose subtask captures a buffer. Returns a weak reference to the buffer. */
async function queueTaskWithSubtask(
	scheduler: TaskScheduler,
): Promise<WeakRef<Uint8Array>> {
	let ref: WeakRef<Uint8Array> | undefined;
	await scheduler.queueTask({
		priority: TaskPriority.Normal,
		task: async function* () {
			const buffer = new Uint8Array(1024 * 1024);
			ref = new WeakRef(buffer);
			yield {
				priority: TaskPriority.Normal,
				task: async function* () {
					return buffer.length;
				},
			};
		},
	});
	return ref!;
}

test("An idle scheduler does not keep the result of the last task alive", async (t) => {
	const scheduler = new TaskScheduler();
	scheduler.start();

	const ref = await queueTaskReturningBuffer(scheduler);
	await collectGarbage();
	t.expect(ref.deref()).toBeUndefined();

	await scheduler.stop();
});

test("An idle scheduler does not keep the last subtask alive", async (t) => {
	const scheduler = new TaskScheduler();
	scheduler.start();

	const ref = await queueTaskWithSubtask(scheduler);
	await collectGarbage();
	t.expect(ref.deref()).toBeUndefined();

	await scheduler.stop();
});

test("Idle waits of the scheduler do not keep promises alive", async (t) => {
	const scheduler = new TaskScheduler();
	scheduler.start();

	const runIdleCycles = async (count: number) => {
		for (let i = 0; i < count; i++) {
			await scheduler.queueTask({
				priority: TaskPriority.Normal,
				task: async function* () {},
			});
			// Let the run loop reach its idle wait before the next task is queued
			await new Promise((resolve) => setImmediate(resolve));
		}
	};
	await runIdleCycles(10);

	const promises: WeakRef<Promise<unknown>>[] = [];
	const stopHook = promiseHooks.onInit((promise) => {
		promises.push(new WeakRef(promise));
	});
	try {
		await runIdleCycles(200);
	} finally {
		stopHook();
	}

	await collectGarbage();
	const alive = promises.filter((promise) => promise.deref() !== undefined);
	t.expect(alive.length).toBeLessThan(20);

	await scheduler.stop();
});
