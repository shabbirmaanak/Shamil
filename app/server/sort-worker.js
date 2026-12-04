// Runs the grouping in a separate thread so the app stays responsive
// and the user can press Stop at any time.
import { parentPort, workerData } from 'node:worker_threads';
import { cluster } from './cluster.js';

const { items, k, overrides } = workerData;
parentPort.postMessage(cluster(items, { k, overrides }));
