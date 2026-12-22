// Shared ArtifactStore singleton bound to the same KV adapter as the TaskStore (no second storage system for metadata).
import { getTaskStore } from './task-store.js';
import { ArtifactStore } from './artifact-store.js';
import { artifactBackendFromEnv } from './artifact-backends.js';
let inst = null, forAdapter = null;
export function getArtifactStore() { const a = getTaskStore().a; if (!inst || forAdapter !== a) { inst = new ArtifactStore(a, { backend: artifactBackendFromEnv() }); /* throws (fail closed) when ARTIFACT_BACKEND=object has no adapter; never a silent local fallback */ forAdapter = a; } return inst; }
export function setArtifactStoreForTests(s) { inst = s; forAdapter = s ? getTaskStore().a : null; }
