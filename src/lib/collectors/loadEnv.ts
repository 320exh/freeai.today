import { config } from "dotenv";

export function loadEnv(options: { quiet?: boolean } = {}) {
  config({ path: ".env.local", ...options });
}
