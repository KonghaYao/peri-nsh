import { config } from "zod";

// Run before the SDK constructs its schemas. Even a caught JIT capability
// probe would violate the bridge's script-src policy.
config({ jitless: true });
