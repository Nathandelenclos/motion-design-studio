import { z } from "zod";

// Set this before Studio schemas are created so Zod skips its CSP-blocked eval probe.
z.config({ jitless: true });
