export type SharedXinlanProfile = {
  id: string;
  name: string;
  enabled: boolean;
  health: 'available' | 'offline' | 'authorization_error' | 'unknown';
  region: 'mainland' | 'hongkong';
  clientTimezone: string;
  lastCheckedAt: string | null;
  failureReason: string | null;
  used: number | null;
  limit: number | null;
};

export type SharedXinlanBridge = {
  listSharedXinlan: () => Promise<{ profiles: SharedXinlanProfile[] }>;
  connectSharedXinlan: (input?: { profileId?: string; name?: string }) => Promise<{ profile: SharedXinlanProfile }>;
  updateSharedXinlan: (id: string, input: { enabled?: boolean; name?: string }) => Promise<{ profile: SharedXinlanProfile }>;
  checkSharedXinlan: (id: string) => Promise<{ profile: SharedXinlanProfile }>;
};

export interface SharedXinlanService {
  xinlanRequest<T>(path: string, method?: string, body?: unknown): Promise<T>;
}
