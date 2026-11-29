/**
 * Store facade.
 *
 * Persistence/projection lives in `storeCore`, authentication/session
 * mutations in `storeAuth`, and boundary sanitizers in `workspaceSanitize`.
 * Import from `@/lib/store` so call sites do not depend on the internal split.
 */
export * from './storeCore';
export * from './storeAuth';
export * from './workspaceSanitize';
