import { homedir } from "node:os";
import { join } from "node:path";

export const PORTAL_URL = "https://insights.inservices.pv.tatamotors/analytics/saw.dll?PortalGo";
export const REPORT_PATH = "PCBU Service > Service Marketing > Next Service Type Report";
export const DATE_FILTER = "Next Service Date Between";
export const DEFAULT_RAILWAY_URL = "https://akar-tata-service-agent-production.up.railway.app";
export const CONNECTOR_PORT = Number(process.env.CONNECTOR_PORT || 3847);

export function dataDir() {
  return process.env.CONNECTOR_DATA_DIR || join(homedir(), ".akar-tata-connector");
}

export function configPath() {
  return join(dataDir(), "config.json");
}

export function downloadsDir() {
  return join(dataDir(), "downloads");
}

export function browserProfileDir() {
  return join(dataDir(), "browser-profile");
}
