// jest setupFilesAfterEnv – runs in each worker process once,
// after the test framework is installed but before any test suites run.
// We register a global afterAll hook that closes the singleton NestJS app
// so DB connections and the Redis client are released cleanly at the end.

import { closeTestApp } from './app-singleton';

// `afterAll` at the top level of a setupFilesAfterEnv file fires after ALL
// suites in this worker have finished (Jest treats the whole file as a suite).
afterAll(closeTestApp, 15000);
