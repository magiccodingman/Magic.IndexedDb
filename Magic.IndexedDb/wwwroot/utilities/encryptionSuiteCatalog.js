import { aesGcmSuite } from "./aesGcmSuite.js";

// Only implementations shipped in this engine can process vault data. There is
// no lookup by URL, runtime registration, or callback supplied by a stored row.
export const encryptionSuites = Object.freeze([aesGcmSuite]);
