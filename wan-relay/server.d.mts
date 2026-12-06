import type http from "node:http";

export interface WanRelayMailboxEnvelope {
  v: 2;
  clientMsgId: string;
  senderRole: "host" | "phone";
  category: "agent_event" | "agent_cmd" | "approval_req" | "approval_resp" | "creative_job" | "chief_snapshot";
  priority: "normal" | "urgent";
  createdAtMs: number;
  nonceHex: string;
  ciphertextB64: string;
}

export interface StoredMailboxItem {
  seq: number;
  storedAtMs: number;
  envelope: WanRelayMailboxEnvelope;
}

export interface RoomMailboxStoreOptions {
  storageDir?: string;
  maxRoomItems?: number;
  ttlMs?: number;
}

export declare class RoomMailboxStore {
  storageDir: string;
  maxRoomItems: number;
  ttlMs: number;
  constructor(options?: RoomMailboxStoreOptions);
  roomFilePath(roomId: string): string;
  loadAllFromDisk(): void;
  persistRoom(roomId: string): void;
  ensureRoomState(roomId: string): unknown;
  getLatestSeq(roomId: string): number;
  getRoomMeta(roomId: string): {
    latestSeq: number;
    hostLastSeenAtMs: number;
    phoneLastSeenAtMs: number;
  };
  touchPresence(roomId: string, role: "host" | "phone", nowMs?: number, persist?: boolean): void;
  validateEnvelope(env: unknown, expectedRole: "host" | "phone"): boolean;
  append(
    roomId: string,
    senderRole: "host" | "phone",
    envelope: WanRelayMailboxEnvelope,
    nowMs?: number,
  ): StoredMailboxItem;
  queryForRecipient(
    roomId: string,
    recipientRole: "host" | "phone",
    afterSeq?: number,
    nowMs?: number,
  ): {
    latestSeq: number;
    hostLastSeenAtMs: number;
    phoneLastSeenAtMs: number;
    items: Array<{ seq: number; envelope: WanRelayMailboxEnvelope }>;
  };
  ackConsume(roomId: string, recipientRole: "host" | "phone", upToSeq: number): void;
  putChiefSnapshot(
    roomId: string,
    envelope: WanRelayMailboxEnvelope,
    nowMs?: number,
  ): { storedAtMs: number; envelope: WanRelayMailboxEnvelope };
  getChiefSnapshot(
    roomId: string,
    nowMs?: number,
  ): {
    updatedAtMs: number;
    hostLastSeenAtMs: number;
    envelope: WanRelayMailboxEnvelope | null;
  };
}

export interface WanRelayCoreOptions {
  authToken: string;
  otaPublishToken?: string;
  storageDir?: string;
  maxRoomItems?: number;
  ttlMs?: number;
}

export interface CloudOtaManifest {
  versionName: string;
  versionCode: number;
  sha256: string;
  sizeBytes: number;
  apkFilename: string;
  downloadPath: string;
  releaseNotes: string;
  channel: "release" | "hotfix";
  updatedAtMs: number;
  updatedAtIso: string;
}

export declare class OtaReleaseStore {
  storageDir: string;
  constructor(options?: { storageDir?: string });
  isConfigured(): boolean;
  getLatestManifest(): CloudOtaManifest | null;
  resolveApkFile(filename: string): { filePath: string; size: number; filename: string } | null;
}

export declare class OmsWanRelayCore {
  authToken: string;
  otaPublishToken: string;
  mailbox: RoomMailboxStore;
  otaStore: OtaReleaseStore;
  rooms: Map<string, unknown>;
  constructor(optionsOrToken: string | WanRelayCoreOptions);
  getHealthSnapshot(): {
    ok: boolean;
    service: string;
    version: string;
    protocolVersions: number[];
    activeRooms: number;
    pairedRooms: number;
    otaAvailable: boolean;
    otaVersionName: string | null;
    otaVersionCode: number | null;
    uptimeSec: number;
  };
  isAuthorizedForOtaRead(authHeader: string | null | undefined): boolean;
  isAuthorizedForOtaPublish(authHeader: string | null | undefined): boolean;
  handleOtaLatestHttp(authHeader: string | null | undefined): {
    status: number;
    body: Record<string, unknown>;
  };
  validateUpgradeParams(
    pathname: string,
    authHeader: string | null | undefined,
    roomId: string,
    role: string,
    afterSeqRaw?: string | null,
  ):
    | { ok: true; protocolVersion: 1 | 2; afterSeq: number }
    | { ok: false; status: number; message: string };
  handlePollHttp(
    url: URL,
    authHeader: string | null | undefined,
  ): {
    status: number;
    body: Record<string, unknown>;
  };
  handleSnapshotPutHttp(
    url: URL,
    authHeader: string | null | undefined,
    bodyObj: unknown,
  ): {
    status: number;
    body: Record<string, unknown>;
  };
  handleSnapshotGetHttp(
    url: URL,
    authHeader: string | null | undefined,
  ): {
    status: number;
    body: Record<string, unknown>;
  };
}

export interface WanRelayServerOptions extends WanRelayCoreOptions {
  host?: string;
  port?: number;
}

export function verifyBearerToken(
  authHeader: string | null | undefined,
  expectedToken: string,
): boolean;

export function encodeWsFrame(opcode: number, payloadBuf: Uint8Array | Buffer): Buffer;

export function startBunWanRelayServer(options: WanRelayServerOptions): {
  server: unknown;
  core: OmsWanRelayCore;
  port: number;
  stop: (closeActiveConnections?: boolean) => void;
};

export function createOmsWanRelayServer(options: WanRelayServerOptions): {
  server: http.Server;
  rooms: Map<string, unknown>;
  core: OmsWanRelayCore;
  stop: () => Promise<void>;
};

export const createWanRelayHttpServer: typeof createOmsWanRelayServer;
