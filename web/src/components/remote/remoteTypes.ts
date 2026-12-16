export const REMOTE_SCOPES = ['read', 'supervised', 'full'] as const;

export type RemoteScope = (typeof REMOTE_SCOPES)[number];

export interface TransportView {
  kind: string;
  endpoint: string;
  enabled: boolean;
  configured: boolean;
}

export interface ServerConfigView {
  enabled: boolean;
  hostId: string;
  name: string;
  environment: string;
  transports: TransportView[];
  pairingEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface HostView {
  id: string;
  name: string;
  environment: string;
  kind: string;
  transport: string;
  endpoint: string;
  status: string;
  scope: string;
  scopes: string[];
  authorized: boolean;
  isLocal: boolean;
  enabled: boolean;
  lastSeenAt: string;
  lastCheckedAt: string;
  lastError: string;
  createdAt: string;
  updatedAt: string;
}

export interface DeviceView {
  id: string;
  name: string;
  status: string;
  requestedScope: string;
  allowedScopes: string[];
  grantedScope: string;
  environment: string;
  platform: string;
  lastSeenAt: string;
  createdAt: string;
  updatedAt: string;
  approvedAt: string;
  revokedAt: string;
  claimExpiresAt: string;
}

export interface SetupLastRunView {
  dispatchId: string;
  runId: string;
  status: string;
  executed: boolean | null;
  reused: boolean | null;
  exitCode: string;
  error: string;
  output: string;
  endedAt: string;
}

export interface SetupView {
  projectId: string;
  hostId: string;
  hostName: string;
  environment: string;
  transport: string;
  command: string;
  mode: string;
  path: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastRun: SetupLastRunView;
}

export interface PairingSecretView {
  code: string;
  qrPayload: string;
  expiresAtMs: number;
  scopes: string[];
  hostName: string;
  environment: string;
  transport: string;
}

export interface RemoteErrorView {
  code: string;
  status: number;
  message: string;
  friendly: string;
  raw: string;
  permissionRelated?: boolean;
}

export type DeviceAction = 'approve' | 'reject' | 'revoke';
