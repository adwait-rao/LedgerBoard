export interface Env {
  DB: D1Database;
  PROJECT_DO: DurableObjectNamespace;
  ASSETS: Fetcher;
  APP_URL?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
}
