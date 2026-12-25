/**
 * Saved accounts, sign-in and MCP connections. The Rust engine offers them in its terminal only:
 * Studio keeps the code that Prime Agent 0.9.8 had for them, which reads and locks the same files.
 */
export const loadPrimeNative = () => import('./vendor/prime-accounts.mjs');
