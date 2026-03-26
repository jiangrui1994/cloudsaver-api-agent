#!/usr/bin/env node

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const DEFAULT_BASE_URL =
  process.env.CLOUDSAVER_BASE_URL || process.env.CS_BASE_URL || "http://127.0.0.1:8008";
const DEFAULT_API_PREFIX = process.env.CLOUDSAVER_API_PREFIX || process.env.CS_API_PREFIX || "/api";
const DEFAULT_SESSION_FILE =
  process.env.CLOUDSAVER_SESSION_FILE || path.join(os.homedir(), ".cloudsaver-agent", "session.json");
const TOKEN_REFRESH_WINDOW_MS = 60 * 1000;
const REQUEST_TIMEOUT_MS = 20 * 1000;
const SEARCH_CACHE_TTL_MS = 30 * 60 * 1000;

const CLOUD_ENDPOINT_MAP = {
  quark: "quark",
  cloud115: "cloud115",
  pan115: "cloud115",
  pan123: "pan123",
  tianyi: "tianyi",
  cloud189: "tianyi",
};

const CLOUD_TYPE_LABEL_MAP = {
  quark: "夸克",
  cloud115: "115",
  pan123: "123",
  tianyi: "天翼",
};

const CLOUD_ROOT_FOLDER_CID = {
  quark: "0",
  cloud115: "0",
  pan123: "0",
  tianyi: "",
};

const SHARE_BROWSE_ROOT = {
  fileId: "",
  fileName: "全部文件",
  isFolder: true,
};

const HELP = `CloudSaver Agent API CLI

Usage:
  node scripts/cloudsaver-api.mjs <command> [options]

Commands:
  login                                   Login and persist session
  search --keyword <text>                 Search resources
  search-links                            Flatten latest/cached search links for index-based select
  select-search-link                      Pick one search link as current resource context
  current-resource                        Show current selected search resource context
  validate-search-links                   Validate cloud links from cached/latest search result
  set-default-folder                      Set per-cloud default save folder (required for --direct)
  get-default-folder                      Show per-cloud default save folder
  clear-default-folder                    Clear per-cloud default save folder
  folders --cloud <type>                  List save folders for cloud drive
  folders-browse                          Browse save folders level-by-level (init/open/back/current)
  share-info                              Resolve share items from share url/code
  share-browse                            Browse share files level-by-level (init/open/back/current)
  share-select                            Select items from current share-browse list
  list-push-plugins                       List enabled after-save plugins for current cloud
  transfer                                Save share to selected folder
  save                                    Alias of transfer
  save-and-push                           Save then trigger plugin push
  push-last-transfer                      Push using last transfer context (no re-save)
  help                                    Show this help

Global options:
  --base-url <url>              Project base url / frontend url (default: ${DEFAULT_BASE_URL})
  --api-prefix <prefix>         API prefix, e.g. /api (default: ${DEFAULT_API_PREFIX})
  --username <name>             Login username
  --password <pass>             Login password
  --session-file <path>         Session file path

Transfer options:
  --cloud <quark|cloud115|pan123|tianyi>
  --share-url <url>
  --share-code <code>
  --receive-code <code>
  --folder-id <id>              Target folder id
  --folder-path <path>          Optional target folder path text for display/push payload
  --direct                      Save to configured default folder (not root fallback)
  --item-indexes <csv|all>      Selected item indexes from share list
  --pdir-fid <id>               Optional share sub-dir id for share-info
  --use-share-selection         Use items selected by share-select (no re-fetch)

Validate options:
  --max-links <n>               Max links to validate (default: 30)
  --refresh-search              Force a fresh search instead of reusing cache

Folder/Share browse options:
  --action <init|open|back|current|root>
  --child-index <n>
  --child-cid <id>
  --from-browse                 For set-default-folder: use current folders-browse location

Search context options:
  --candidate-index <n>         select-search-link index from search-links

Push options (save-and-push / push-last-transfer / transfer with --push-plugin-id):
  --push-plugin-id <id>
  --push-params-json <json>
  --resource-title <text>
  --resource-content <text>
  --resource-cloud-links-json <json-array>

Credential fallback order:
  CLI args > env(CLOUDSAVER_*/CS_*) > saved session creds
`;

class CliError extends Error {
  constructor(message, detail = undefined) {
    super(message);
    this.name = "CliError";
    this.detail = detail;
  }
}

const parseArgs = (argv) => {
  const result = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      result._.push(token);
      continue;
    }

    const raw = token.slice(2);
    const eq = raw.indexOf("=");
    if (eq >= 0) {
      const key = raw.slice(0, eq);
      const value = raw.slice(eq + 1);
      result[key] = value;
      continue;
    }

    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      result[raw] = true;
      continue;
    }

    result[raw] = next;
    i += 1;
  }
  return result;
};

const isNonEmptyString = (value) => typeof value === "string" && value.trim().length > 0;

const asString = (value, fallback = "") => {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    return String(value);
  }
  return fallback;
};

const asOptionalString = (value) => {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const decodeBasicHtmlEntities = (value) => {
  return asString(value)
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
};

const stripHtmlTags = (value) => {
  return decodeBasicHtmlEntities(value).replace(/<[^>]*>/g, " ");
};

const normalizeDisplayText = (value) => {
  return stripHtmlTags(value).replace(/\s+/g, " ").trim();
};

const normalizeBaseUrl = (value) => {
  if (!isNonEmptyString(value)) {
    throw new CliError("base url 不能为空");
  }
  return value.replace(/\/+$/, "");
};

const normalizeApiPrefix = (value) => {
  if (!value) {
    return "";
  }
  const str = asString(value, "").trim();
  if (!str) {
    return "";
  }
  const withLeadingSlash = str.startsWith("/") ? str : `/${str}`;
  return withLeadingSlash === "/" ? "" : withLeadingSlash.replace(/\/+$/, "");
};

const base64UrlDecodeJson = (segment) => {
  if (!segment) {
    return undefined;
  }
  const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
  const padding = (4 - (normalized.length % 4)) % 4;
  const payload = normalized + "=".repeat(padding);
  try {
    return JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
  } catch {
    return undefined;
  }
};

const decodeJwtExp = (token) => {
  if (!token || typeof token !== "string") {
    return undefined;
  }
  const parts = token.split(".");
  if (parts.length !== 3) {
    return undefined;
  }
  const payload = base64UrlDecodeJson(parts[1]);
  if (!payload || typeof payload.exp !== "number") {
    return undefined;
  }
  return payload.exp * 1000;
};

const buildQueryString = (query) => {
  const params = new URLSearchParams();
  Object.entries(query || {}).forEach(([key, raw]) => {
    if (raw === undefined || raw === null) {
      return;
    }
    const value = String(raw).trim();
    if (value.length === 0) {
      return;
    }
    params.set(key, value);
  });
  const encoded = params.toString();
  return encoded ? `?${encoded}` : "";
};

const parseJsonOption = (raw, optionName) => {
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(String(raw));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("必须是 JSON 对象");
    }
    return parsed;
  } catch (error) {
    throw new CliError(`参数 --${optionName} 不是合法 JSON 对象`, {
      option: optionName,
      raw,
      cause: error instanceof Error ? error.message : "unknown",
    });
  }
};

const parseJsonArrayOption = (raw, optionName) => {
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(String(raw));
    if (!Array.isArray(parsed)) {
      throw new Error("必须是 JSON 数组");
    }
    return parsed;
  } catch (error) {
    throw new CliError(`参数 --${optionName} 不是合法 JSON 数组`, {
      option: optionName,
      raw,
      cause: error instanceof Error ? error.message : "unknown",
    });
  }
};

const parseAction = (raw, allowed, defaultValue) => {
  const value = asString(raw, defaultValue).trim().toLowerCase() || defaultValue;
  if (!allowed.includes(value)) {
    throw new CliError(`不支持的 action: ${raw}`, {
      action: raw,
      allowed,
    });
  }
  return value;
};

const getCloudRootFolderId = (cloud) => CLOUD_ROOT_FOLDER_CID[cloud];

const toFolderPathString = (pathItems = []) => {
  const names = (Array.isArray(pathItems) ? pathItems : []).map((item) => asString(item?.name));
  const filtered = names.filter((name) => name && name !== "根目录");
  return filtered.join("/");
};

const toSharePathString = (pathItems = []) => {
  const names = (Array.isArray(pathItems) ? pathItems : []).map((item) => asString(item?.fileName));
  const filtered = names.filter((name) => name && name !== SHARE_BROWSE_ROOT.fileName);
  return filtered.join("/");
};

const includesAny = (message, keywords) => keywords.some((keyword) => message.includes(keyword));

const inferValidityReason = (message) => {
  if (!message) return "unknown";
  if (includesAny(message, ["过期", "expired"])) return "expired";
  if (includesAny(message, ["提取码", "密码", "passcode", "receive_code"])) return "password_required";
  if (includesAny(message, ["权限", "forbidden", "拒绝", "unauthorized"])) return "permission_denied";
  if (includesAny(message, ["限流", "频繁", "rate", "too many"])) return "rate_limited";
  if (includesAny(message, ["不存在", "未找到", "失效", "取消分享", "not found"])) return "not_found";
  if (includesAny(message, ["超时", "timeout", "network", "连接"])) return "network_error";
  return "unknown";
};

const normalizeCloudType = (value) => {
  const key = asString(value, "").trim().toLowerCase();
  const mapped = CLOUD_ENDPOINT_MAP[key];
  if (!mapped) {
    throw new CliError(`不支持的云盘类型: ${value}`);
  }
  return mapped;
};

const tryNormalizeCloudType = (value) => {
  try {
    return normalizeCloudType(value);
  } catch {
    return undefined;
  }
};

const toCloudTypeLabel = (value) => {
  const normalized = tryNormalizeCloudType(value);
  if (!normalized) {
    return asString(value);
  }
  return CLOUD_TYPE_LABEL_MAP[normalized] || normalized;
};

const parseItemIndexes = (raw, maxCount) => {
  if (!raw || String(raw).trim().toLowerCase() === "all") {
    return Array.from({ length: maxCount }, (_, index) => index);
  }

  const parts = String(raw)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    throw new CliError("--item-indexes 不能为空");
  }

  const unique = new Set();
  for (const part of parts) {
    const index = Number(part);
    if (!Number.isInteger(index) || index < 0 || index >= maxCount) {
      throw new CliError(`无效的 item index: ${part} (有效范围 0-${Math.max(maxCount - 1, 0)})`);
    }
    unique.add(index);
  }

  return Array.from(unique.values()).sort((a, b) => a - b);
};

const parseShareUrl = (rawUrl) => {
  if (!rawUrl) {
    return {};
  }
  let url;
  try {
    url = new URL(String(rawUrl));
  } catch {
    throw new CliError("--share-url 不是合法 URL", { rawUrl });
  }

  const host = url.hostname.toLowerCase();
  const pathName = url.pathname;
  const search = url.searchParams;

  const receiveCode =
    search.get("accessCode") ||
    search.get("accesscode") ||
    search.get("passcode") ||
    search.get("password") ||
    search.get("pwd") ||
    search.get("sharePwd") ||
    undefined;

  if (host.includes("pan.quark.cn")) {
    const match = pathName.match(/\/s\/([^/?#]+)/i);
    return {
      cloudType: "quark",
      shareCode: match?.[1],
      receiveCode,
    };
  }

  if (host.includes("115.com") || host.includes("anxia.com") || host.includes("115cdn.com")) {
    const match = pathName.match(/\/s\/([^/?#]+)/i);
    return {
      cloudType: "cloud115",
      shareCode: match?.[1],
      receiveCode,
    };
  }

  if (/123[^/]*\.com$/i.test(host) || host.includes("123pan.com") || host.includes("123912.com")) {
    const match = pathName.match(/\/s\/([^/?#]+)/i);
    return {
      cloudType: "pan123",
      shareCode: match?.[1],
      receiveCode,
    };
  }

  if (host.includes("cloud.189.cn")) {
    const queryCode = search.get("code");
    const pathMatch = pathName.match(/\/t\/([^/?#]+)/i);
    return {
      cloudType: "tianyi",
      shareCode: queryCode || pathMatch?.[1],
      receiveCode,
    };
  }

  return {
    shareCode: undefined,
    receiveCode,
  };
};

const resolveShareInput = (args) => {
  const parsedFromUrl = parseShareUrl(args["share-url"]);

  const cloud = normalizeCloudType(
    args.cloud || parsedFromUrl.cloudType || process.env.CLOUDSAVER_DEFAULT_CLOUD || "quark"
  );
  const shareCode = asOptionalString(args["share-code"]) || asOptionalString(parsedFromUrl.shareCode);
  const receiveCode = asOptionalString(args["receive-code"]) || asOptionalString(parsedFromUrl.receiveCode);
  const shareUrl = asOptionalString(args["share-url"]);

  if (!shareCode) {
    throw new CliError("缺少分享码，请提供 --share-code 或可解析的 --share-url");
  }

  return {
    cloud,
    shareCode,
    receiveCode,
    shareUrl,
  };
};

const buildSavePayload = ({ cloud, shareInput, shareInfo, selectedItems, folderId }) => {
  switch (cloud) {
    case "quark": {
      const fids = selectedItems.map((item) => asString(item.fileId));
      const fidTokens = selectedItems.map((item) => asString(item.fileIdToken));
      const missingToken = fidTokens.some((item) => !item);
      if (missingToken) {
        throw new CliError("夸克转存失败: 选中的资源缺少 fileIdToken，无法执行保存");
      }

      return {
        shareCode: asString(shareInfo.pwdId || shareInput.shareCode),
        receiveCode: asString(shareInfo.stoken || shareInput.receiveCode),
        fids,
        fidTokens,
        folderId,
      };
    }

    case "cloud115": {
      return {
        shareCode: shareInput.shareCode,
        receiveCode: shareInput.receiveCode || "",
        fids: selectedItems.map((item) => asString(item.fileId)),
        folderId,
      };
    }

    case "pan123": {
      return {
        shareCode: shareInput.shareCode,
        receiveCode: shareInput.receiveCode || "",
        folderId,
        shareInfoList: selectedItems.map((item) => ({
          fileId: asString(item.fileId),
          fileName: asString(item.fileName),
          fileSize: item.fileSize,
          isFolder: Boolean(item.isFolder),
          etag: asString(item.etag, ""),
        })),
      };
    }

    case "tianyi": {
      return {
        shareCode: shareInput.shareCode,
        receiveCode: shareInput.receiveCode || "",
        folderId,
        shareId: shareInfo.shareId,
        isFolder: Boolean(shareInfo.isFolder),
        shareInfoList: selectedItems.map((item) => ({
          fileId: asString(item.fileId),
          fileName: asString(item.fileName),
          fileSize: item.fileSize,
          isFolder: Boolean(item.isFolder),
        })),
      };
    }

    default:
      throw new CliError(`未实现的云盘类型: ${cloud}`);
  }
};

class CloudSaverClient {
  constructor(options) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl || DEFAULT_BASE_URL);
    this.apiPrefix = normalizeApiPrefix(options.apiPrefix ?? DEFAULT_API_PREFIX);
    this.sessionFile = options.sessionFile || DEFAULT_SESSION_FILE;
    this.timeoutMs = Number(options.timeoutMs || REQUEST_TIMEOUT_MS);

    this.inputUsername = asOptionalString(options.username);
    this.inputPassword = asOptionalString(options.password);

    this.session = undefined;
  }

  async loadSession() {
    if (this.session !== undefined) {
      return this.session;
    }

    try {
      const raw = await fs.readFile(this.sessionFile, "utf8");
      const parsed = JSON.parse(raw);
      this.session = parsed && typeof parsed === "object" ? parsed : {};
    } catch (error) {
      if (error && typeof error === "object" && error.code === "ENOENT") {
        this.session = {};
      } else {
        throw new CliError("读取 session 文件失败", {
          sessionFile: this.sessionFile,
          cause: error instanceof Error ? error.message : "unknown",
        });
      }
    }

    return this.session;
  }

  async saveSession() {
    const session = (await this.loadSession()) || {};
    const dir = path.dirname(this.sessionFile);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(this.sessionFile, `${JSON.stringify(session, null, 2)}\n`, "utf8");
    try {
      await fs.chmod(this.sessionFile, 0o600);
    } catch {
      // ignore on file systems that do not support chmod
    }
  }

  async updateSession(mutator) {
    const session = (await this.loadSession()) || {};
    const next = (mutator && (await mutator(session))) || session;
    this.session = next && typeof next === "object" ? next : session;
    await this.saveSession();
    return this.session;
  }

  resolveCredentials() {
    const session = this.session || {};
    const username =
      this.inputUsername ||
      process.env.CLOUDSAVER_USERNAME ||
      process.env.CS_USERNAME ||
      asOptionalString(session.username);
    const password =
      this.inputPassword ||
      process.env.CLOUDSAVER_PASSWORD ||
      process.env.CS_PASSWORD ||
      asOptionalString(session.password);

    if (!username || !password) {
      throw new CliError("缺少登录信息，请先提供登录账号和登录密码。若不是默认服务，请同时提供 CloudSaver 部署地址。");
    }

    return { username, password };
  }

  isTokenUsable(token, expiresAt) {
    if (!token) {
      return false;
    }
    if (!expiresAt || Number.isNaN(Number(expiresAt))) {
      return true;
    }
    return Number(expiresAt) - TOKEN_REFRESH_WINDOW_MS > Date.now();
  }

  buildUrl(pathName, query = undefined) {
    const queryString = buildQueryString(query);
    return `${this.baseUrl}${this.apiPrefix}${pathName}${queryString}`;
  }

  async rawFetch(pathName, options = {}) {
    const url = this.buildUrl(pathName, options.query);
    const headers = {
      Accept: "application/json",
      ...(options.headers || {}),
    };

    let body;
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.body);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await fetch(url, {
        method: options.method || "GET",
        headers,
        body,
        signal: controller.signal,
      });

      const rawText = await response.text();
      let parsed;
      try {
        parsed = rawText ? JSON.parse(rawText) : undefined;
      } catch {
        parsed = undefined;
      }

      return {
        status: response.status,
        ok: response.ok,
        headers: response.headers,
        body: parsed,
        rawText,
        url,
      };
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new CliError(`请求超时(${this.timeoutMs}ms): ${url}`);
      }
      throw new CliError("网络请求失败", {
        url,
        cause: error instanceof Error ? error.message : "unknown",
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async login({ force = false } = {}) {
    const session = await this.loadSession();
    if (!force && this.isTokenUsable(session.token, session.expiresAt)) {
      return {
        token: session.token,
        expiresAt: session.expiresAt,
        username: session.username,
      };
    }

    const credentials = this.resolveCredentials();

    const response = await this.rawFetch("/user/login", {
      method: "POST",
      body: {
        username: credentials.username,
        password: credentials.password,
      },
    });

    if (!response.ok) {
      throw new CliError("登录失败", {
        status: response.status,
        url: response.url,
        response: response.body || response.rawText,
      });
    }

    const token = response.body?.data?.token;
    if (!token || typeof token !== "string") {
      throw new CliError("登录响应缺少 token", {
        status: response.status,
        response: response.body,
      });
    }

    const expiresAt = decodeJwtExp(token) || Date.now() + 5 * 60 * 60 * 1000;

    this.session = {
      ...session,
      baseUrl: this.baseUrl,
      apiPrefix: this.apiPrefix,
      username: credentials.username,
      password: credentials.password,
      token,
      expiresAt,
      updatedAt: Date.now(),
    };

    await this.saveSession();

    return {
      token,
      expiresAt,
      username: credentials.username,
    };
  }

  async ensureToken() {
    const session = await this.loadSession();
    if (this.isTokenUsable(session.token, session.expiresAt)) {
      return session.token;
    }
    const loginResult = await this.login({ force: true });
    return loginResult.token;
  }

  async request(pathName, options = {}, allowRetry = true) {
    const token = await this.ensureToken();

    const response = await this.rawFetch(pathName, {
      ...options,
      headers: {
        ...(options.headers || {}),
        Authorization: `Bearer ${token}`,
      },
    });

    if (response.status === 401 && allowRetry) {
      await this.login({ force: true });
      return this.request(pathName, options, false);
    }

    const payload = response.body;
    if (!response.ok) {
      throw new CliError("请求失败", {
        status: response.status,
        url: response.url,
        response: payload || response.rawText,
      });
    }

    if (!payload || typeof payload !== "object") {
      throw new CliError("响应不是 JSON", {
        status: response.status,
        url: response.url,
        raw: response.rawText,
      });
    }

    if (payload.success === false) {
      throw new CliError(payload.message || "业务请求失败", {
        status: response.status,
        code: payload.code,
        response: payload,
      });
    }

    return payload;
  }

  async search({ keyword, channelId, lastMessageId }) {
    return this.request("/search", {
      method: "GET",
      query: {
        keyword,
        channelId,
        lastMessageId,
      },
    });
  }

  async saveLastSearch({ keyword, channelId, lastMessageId, channels }) {
    const session = await this.loadSession();
    session.lastSearch = {
      keyword: asString(keyword),
      channelId: asString(channelId),
      lastMessageId: asString(lastMessageId),
      fetchedAt: Date.now(),
      channels: Array.isArray(channels) ? channels : [],
    };
    this.session = session;
    await this.saveSession();
  }

  async getLastSearch() {
    const session = await this.loadSession();
    const last = session.lastSearch;
    if (!last || typeof last !== "object") {
      return undefined;
    }
    return last;
  }

  async searchChannels({ keyword, channelId }) {
    return this.request("/search/channels", {
      method: "GET",
      query: {
        keyword,
        channelId,
      },
    });
  }

  async listFolders({ cloud, parentCid }) {
    return this.request(`/${cloud}/folders`, {
      method: "GET",
      query: {
        parentCid,
      },
    });
  }

  async getShareInfo({ cloud, shareCode, receiveCode, pdirFid }) {
    return this.request(`/${cloud}/share-info`, {
      method: "GET",
      query: {
        shareCode,
        receiveCode,
        pdirFid,
      },
    });
  }

  async getShareList({ cloud, pwdId, stoken, pdirFid, shareInfo }) {
    return this.request(`/${cloud}/share-list`, {
      method: "POST",
      body: {
        pwdId,
        stoken,
        pdirFid,
        shareInfo,
      },
    });
  }

  async save({ cloud, payload }) {
    return this.request(`/${cloud}/save`, {
      method: "POST",
      body: payload,
    });
  }

  async listPlugins() {
    return this.request("/plugins/list", {
      method: "GET",
    });
  }

  async runPlugin({ id, builtInParams }) {
    return this.request("/plugins/run", {
      method: "POST",
      body: {
        id,
        builtInParams,
      },
    });
  }
}

const printJson = (value) => {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
};

const summarizeSearch = (channels = []) => {
  const total = channels.reduce((sum, channel) => sum + (channel?.list?.length || 0), 0);
  return {
    channelCount: channels.length,
    resourceCount: total,
  };
};

const normalizeCloudLinks = (rawLinks) => {
  const list = Array.isArray(rawLinks) ? rawLinks : [];
  return list
    .map((item) => ({
      link: asString(item?.link),
      cloudType: asString(item?.cloudType),
    }))
    .filter((item) => Boolean(item.link && item.cloudType));
};

const isTransferSupportedCloudType = (cloudType) => Boolean(tryNormalizeCloudType(cloudType));

const buildResourceName = ({ title, content, fallback = "" }) => {
  const titleText = normalizeDisplayText(title);
  if (titleText) return titleText;
  const contentText = normalizeDisplayText(content);
  if (contentText) return contentText.slice(0, 100);
  return fallback;
};

const buildSearchLinkView = (link) => ({
  candidateIndex: link.candidateIndex,
  resourceIndex: link.resourceIndex,
  resourceName: link.resourceName,
  cloudType: link.cloudType,
  cloudTypeLabel: toCloudTypeLabel(link.cloudType),
  transferSupported: Boolean(link.transferSupported),
  channelName: link.channelName,
  link: link.link,
});

const buildSearchResourceView = (resource) => ({
  resourceIndex: resource.resourceIndex,
  resourceName: resource.resourceName,
  channelName: resource.channelName,
  cloudTypes: resource.cloudTypes,
  cloudTypeLabels: resource.cloudTypes.map((item) => toCloudTypeLabel(item)),
  transferSupportedCloudTypes: resource.transferSupportedCloudTypes,
  transferSupportedCloudTypeLabels: resource.transferSupportedCloudTypes.map((item) =>
    toCloudTypeLabel(item)
  ),
});

const toSearchMatrix = (channels = []) => {
  const resources = [];
  const links = [];
  let resourceIndex = 0;

  channels.forEach((channelResult, channelIndex) => {
    const channelName = asString(channelResult?.channelInfo?.name);
    const list = Array.isArray(channelResult?.list) ? channelResult.list : [];
    list.forEach((item, itemIndex) => {
      const title = asString(item?.title || item?.completeTitle);
      const content = asString(item?.content || item?.description);
      const resourceName = buildResourceName({
        title,
        content,
        fallback: `resource-${resourceIndex}`,
      });
      const cloudLinks = normalizeCloudLinks(item?.cloudLinks);
      const supportSaveLinks = normalizeCloudLinks(item?.supportSaveLinks);
      const currentResourceIndex = resourceIndex;
      const cloudTypes = Array.from(new Set(cloudLinks.map((x) => x.cloudType)));
      const transferSupportedCloudTypes = cloudTypes.filter((x) => isTransferSupportedCloudType(x));

      resources.push({
        resourceIndex: currentResourceIndex,
        channelIndex,
        itemIndex,
        channelName,
        resourceName,
        title,
        content,
        messageId: asString(item?.messageId),
        cloudTypes,
        transferSupportedCloudTypes,
        cloudLinks,
        supportSaveLinks,
      });

      cloudLinks.forEach((link, linkIndexInResource) => {
        const transferSupported = isTransferSupportedCloudType(link.cloudType);
        links.push({
          candidateIndex: links.length,
          resourceIndex: currentResourceIndex,
          channelIndex,
          itemIndex,
          linkIndex: linkIndexInResource,
          channelName,
          resourceName,
          title,
          content,
          messageId: asString(item?.messageId),
          cloudType: link.cloudType,
          transferSupported,
          link: link.link,
        });
      });

      resourceIndex += 1;
    });
  });

  return { resources, links };
};

const toSearchResourceRecords = (channels = []) => toSearchMatrix(channels).links;

const dedupRecordsByLink = (records) => {
  const map = new Map();
  records.forEach((item) => {
    const key = `${item.cloudType}::${item.link}`;
    if (!map.has(key)) {
      map.set(key, item);
    }
  });
  return Array.from(map.values());
};

const inferErrorMessageFromDetail = (detail) => {
  if (!detail || typeof detail !== "object") {
    return "";
  }
  if (typeof detail.response === "string") {
    return detail.response;
  }
  if (detail.response && typeof detail.response === "object") {
    return (
      asString(detail.response?.message) ||
      asString(detail.response?.error) ||
      asString(detail.response?.msg)
    );
  }
  return "";
};

const probeLinkValidity = async (client, candidate) => {
  const normalizedCloudType = tryNormalizeCloudType(candidate.cloudType);
  if (!normalizedCloudType) {
    return {
      status: "error",
      reason: "unsupported_cloud",
      message: `暂不支持该网盘类型检测: ${candidate.cloudType}`,
    };
  }

  let shareInput;
  try {
    shareInput = resolveShareInput({
      cloud: normalizedCloudType,
      "share-url": candidate.link,
    });
  } catch (error) {
    return {
      status: "invalid",
      reason: "parse_error",
      message: asString(error?.message) || "链接解析失败",
    };
  }

  try {
    const response = await client.getShareInfo({
      cloud: shareInput.cloud,
      shareCode: shareInput.shareCode,
      receiveCode: shareInput.receiveCode,
    });
    const listCount = Array.isArray(response?.data?.list) ? response.data.list.length : 0;
    if (listCount > 0) {
      return {
        status: "valid",
        reason: "ok",
        message: "链接有效",
        listCount,
      };
    }

    return {
      status: "invalid",
      reason: "empty",
      message: "未返回可用资源",
      listCount,
    };
  } catch (error) {
    const message =
      asString(error?.message) ||
      inferErrorMessageFromDetail(error?.detail) ||
      "检测失败";
    const reason = inferValidityReason(message.toLowerCase());
    const statusCode = Number(error?.detail?.status || 0);

    if (statusCode === 401 || statusCode === 403 || reason === "permission_denied") {
      return {
        status: "error",
        reason: "permission_denied",
        message,
        statusCode,
      };
    }

    if (
      reason === "not_found" ||
      reason === "expired" ||
      reason === "password_required" ||
      reason === "parse_error"
    ) {
      return {
        status: "invalid",
        reason,
        message,
      };
    }

    if (statusCode === 0 || reason === "network_error") {
      return {
        status: "error",
        reason: "network_error",
        message,
      };
    }

    return {
      status: "error",
      reason: reason === "unknown" ? "probe_failed" : reason,
      message,
      statusCode,
    };
  }
};

const buildValiditySummary = (results) => {
  const summary = {
    total: results.length,
    validCount: 0,
    invalidCount: 0,
    errorCount: 0,
  };

  results.forEach((item) => {
    if (item.validity?.status === "valid") summary.validCount += 1;
    if (item.validity?.status === "invalid") summary.invalidCount += 1;
    if (item.validity?.status === "error") summary.errorCount += 1;
  });

  return summary;
};

const buildValidatedCandidateView = (item) => {
  const transferSupported = isTransferSupportedCloudType(item.cloudType);
  const validityStatus = asString(item?.validity?.status || "unknown");
  return {
    candidateIndex: item.candidateIndex,
    resourceIndex: item.resourceIndex,
    resourceName: asString(item.resourceName || buildResourceName({ title: item.title, content: item.content })),
    cloudType: item.cloudType,
    cloudTypeLabel: toCloudTypeLabel(item.cloudType),
    transferSupported,
    validityStatus,
    availableForTransfer: transferSupported && validityStatus === "valid",
    validityReason: asString(item?.validity?.reason || ""),
    link: item.link,
  };
};

const resolveSearchChannelsWithCache = async (
  client,
  {
    keyword,
    channelId,
    lastMessageId,
    forceRefresh = false,
  }
) => {
  const normalizedKeyword = asString(keyword);
  const normalizedChannelId = asString(channelId);
  const normalizedLastMessageId = asString(lastMessageId);

  if (!forceRefresh) {
    const cached = await client.getLastSearch();
    if (cached) {
      const cacheAge = Date.now() - Number(cached.fetchedAt || 0);
      const matched =
        asString(cached.keyword) === normalizedKeyword &&
        asString(cached.channelId) === normalizedChannelId &&
        asString(cached.lastMessageId) === normalizedLastMessageId;
      if (matched && cacheAge >= 0 && cacheAge <= SEARCH_CACHE_TTL_MS) {
        return {
          source: "cache",
          channels: Array.isArray(cached.channels) ? cached.channels : [],
          fetchedAt: Number(cached.fetchedAt || 0),
        };
      }
    }
  }

  const response = await client.search({
    keyword: normalizedKeyword,
    channelId: asOptionalString(normalizedChannelId),
    lastMessageId: asOptionalString(normalizedLastMessageId),
  });
  const channels = Array.isArray(response.data) ? response.data : [];
  await client.saveLastSearch({
    keyword: normalizedKeyword,
    channelId: normalizedChannelId,
    lastMessageId: normalizedLastMessageId,
    channels,
  });
  return {
    source: "live",
    channels,
    fetchedAt: Date.now(),
  };
};

const resolveCloudTypeFromArgsOrSession = (args, session, fallback = "quark") => {
  return normalizeCloudType(
    args.cloud ||
      session?.shareBrowse?.cloud ||
      session?.currentResourceContext?.selectedLink?.cloudType ||
      process.env.CLOUDSAVER_DEFAULT_CLOUD ||
      fallback
  );
};

const resolveShareInputWithSession = (args, session) => {
  const hasExplicitShare = Boolean(asOptionalString(args["share-code"]) || asOptionalString(args["share-url"]));
  if (hasExplicitShare) {
    return resolveShareInput(args);
  }

  const shareBrowseInput = session?.shareBrowse?.shareInput;
  if (shareBrowseInput?.shareCode) {
    return {
      cloud: normalizeCloudType(args.cloud || shareBrowseInput.cloud || "quark"),
      shareCode: asString(shareBrowseInput.shareCode),
      receiveCode: asOptionalString(args["receive-code"]) || asOptionalString(shareBrowseInput.receiveCode),
      shareUrl: asOptionalString(args["share-url"]) || asOptionalString(shareBrowseInput.shareUrl),
    };
  }

  const selectedLink = session?.currentResourceContext?.selectedLink;
  if (selectedLink?.link) {
    return resolveShareInput({
      cloud: args.cloud || selectedLink.cloudType,
      "share-url": selectedLink.link,
      "receive-code": args["receive-code"],
    });
  }

  throw new CliError(
    "缺少分享链接，请提供 --share-url/--share-code，或先执行 select-search-link/share-browse init"
  );
};

const inferFolderPathFromSession = (session, cloud, folderId) => {
  const folderIdStr = asString(folderId);
  const defaultFolder = session?.defaultFolders?.[cloud];
  if (defaultFolder && asString(defaultFolder.folderId) === folderIdStr) {
    return asString(defaultFolder.folderPath);
  }

  const browse = session?.folderBrowse;
  if (browse?.cloud === cloud) {
    const last = Array.isArray(browse.path) ? browse.path[browse.path.length - 1] : undefined;
    if (last && asString(last.cid) === folderIdStr) {
      return toFolderPathString(browse.path);
    }
  }

  return "";
};

const resolveTargetFolder = async (client, args, cloud) => {
  const session = await client.loadSession();
  const defaultFolder = session?.defaultFolders?.[cloud];
  const directMode = Boolean(args.direct);
  const hasFolderId = args["folder-id"] !== undefined;

  if (hasFolderId && typeof args["folder-id"] === "boolean") {
    throw new CliError("--folder-id 缺少值");
  }

  if (directMode) {
    if (!defaultFolder || defaultFolder.folderId === undefined) {
      throw new CliError(
        `当前云盘(${cloud})未配置默认转存目录。请先执行 set-default-folder，再使用 --direct。`
      );
    }
    return {
      folderId: asString(defaultFolder.folderId),
      folderPath: asString(defaultFolder.folderPath),
      direct: true,
      source: "default-folder",
    };
  }

  if (hasFolderId) {
    const folderId = asString(args["folder-id"]);
    const folderPath =
      asOptionalString(args["folder-path"]) || inferFolderPathFromSession(session, cloud, folderId);
    return {
      folderId,
      folderPath,
      direct: false,
      source: "explicit-folder",
    };
  }

  if (defaultFolder && defaultFolder.folderId !== undefined) {
    return {
      folderId: asString(defaultFolder.folderId),
      folderPath: asString(defaultFolder.folderPath),
      direct: false,
      source: "default-folder",
    };
  }

  throw new CliError(`缺少 --folder-id，且当前云盘(${cloud})未配置默认目录。`);
};

const fetchShareListing = async (client, { shareInput, pdirFid, shareMeta = {} }) => {
  const normalizedPdir = pdirFid === undefined || pdirFid === null ? "" : asString(pdirFid);
  const useShareListApi =
    (shareInput.cloud === "quark" || shareInput.cloud === "tianyi") && normalizedPdir !== "";

  if (useShareListApi) {
    let pwdId = asOptionalString(shareMeta.pwdId);
    let stoken = asOptionalString(shareMeta.stoken);
    let shareId = shareMeta.shareId;
    if (!pwdId || !stoken) {
      const rootInfo = await client.getShareInfo({
        cloud: shareInput.cloud,
        shareCode: shareInput.shareCode,
        receiveCode: shareInput.receiveCode,
      });
      const rootData = rootInfo?.data || {};
      pwdId = asOptionalString(rootData.pwdId) || shareInput.shareCode;
      stoken = asOptionalString(rootData.stoken) || shareInput.receiveCode || "";
      shareId = rootData.shareId ?? shareId;
    }

    const response = await client.getShareList({
      cloud: shareInput.cloud,
      pwdId: pwdId || shareInput.shareCode,
      stoken: stoken || "",
      pdirFid: normalizedPdir,
      shareInfo: {
        shareId,
        isFolder: true,
      },
    });

    const data = response?.data || {};
    return {
      shareInfo: {
        ...data,
        pwdId: asString(data.pwdId || pwdId || shareInput.shareCode),
        stoken: asString(data.stoken || stoken || ""),
        shareId: data.shareId ?? shareId,
      },
      source: "share-list",
    };
  }

  const response = await client.getShareInfo({
    cloud: shareInput.cloud,
    shareCode: shareInput.shareCode,
    receiveCode: shareInput.receiveCode,
    pdirFid: normalizedPdir,
  });
  return {
    shareInfo: response?.data || {},
    source: "share-info",
  };
};

const resolveTransferSelection = async (client, args, shareInput, session) => {
  if (args["use-share-selection"]) {
    const selection = session?.shareSelection;
    if (!selection || selection.cloud !== shareInput.cloud || selection.shareCode !== shareInput.shareCode) {
      throw new CliError("未找到可用的 share-select 结果，请先执行 share-select");
    }
    const selectedItems = Array.isArray(selection.selectedItems) ? selection.selectedItems : [];
    if (selectedItems.length === 0) {
      throw new CliError("share-select 结果为空，请重新选择资源");
    }
    return {
      selectedItems,
      indexes: Array.isArray(selection.selectedIndexes) ? selection.selectedIndexes : [],
      pdirFid: asString(selection.pdirFid || ""),
      shareInfo: {
        ...(selection.shareMeta || {}),
        list: selectedItems,
      },
      selectionSource: "share-selection",
    };
  }

  const pdirFid = asOptionalString(args["pdir-fid"]);
  const browseShareMeta =
    session?.shareBrowse?.cloud === shareInput.cloud &&
    session?.shareBrowse?.shareInput?.shareCode === shareInput.shareCode
      ? session?.shareBrowse?.shareMeta || {}
      : {};
  const listing = await fetchShareListing(client, {
    shareInput,
    pdirFid,
    shareMeta: browseShareMeta,
  });
  const list = Array.isArray(listing.shareInfo.list) ? listing.shareInfo.list : [];
  if (list.length === 0) {
    throw new CliError("分享链接没有可转存资源", {
      shareInput,
      pdirFid: pdirFid || "",
      source: listing.source,
    });
  }
  const indexes = parseItemIndexes(args["item-indexes"], list.length);
  const selectedItems = indexes.map((index) => list[index]);
  return {
    selectedItems,
    indexes,
    pdirFid: pdirFid || "",
    shareInfo: listing.shareInfo,
    selectionSource: listing.source,
  };
};

const pickPluginResourceSelect = (selectedItems) => {
  const folders = (Array.isArray(selectedItems) ? selectedItems : []).filter(
    (item) => Boolean(item?.isFolder)
  );
  if (folders.length === 1) {
    return folders[0];
  }
  return null;
};

const buildShareUrlStr = (cloudLinks) => {
  return normalizeCloudLinks(cloudLinks).reduce(
    (acc, cur) => acc + "网盘（" + cur.cloudType + "）:" + cur.link,
    ""
  );
};

const buildPushBuiltInParams = ({
  args,
  session,
  resourceContextOverride,
  shareInput,
  selectedItems,
  folderTarget,
  saveResponse,
}) => {
  const resourceContext = resourceContextOverride || session?.currentResourceContext || {};
  const inputCloudLinks = parseJsonArrayOption(
    args["resource-cloud-links-json"],
    "resource-cloud-links-json"
  );
  const cloudLinks = normalizeCloudLinks(
    inputCloudLinks.length > 0 ? inputCloudLinks : resourceContext.cloudLinks
  );
  const selectedFolder = pickPluginResourceSelect(selectedItems);
  const customPushParams = parseJsonOption(args["push-params-json"], "push-params-json");

  return {
    title: asString(args["resource-title"] || resourceContext.title || ""),
    firstShareUrl: asString(cloudLinks[0]?.link || shareInput.shareUrl || ""),
    shareUrlStr: buildShareUrlStr(cloudLinks),
    description: asString(args["resource-content"] || resourceContext.content || ""),
    shareUrl: asString(shareInput.shareUrl || resourceContext?.selectedLink?.link || ""),
    shareTitle: asString(selectedFolder?.fileName || ""),
    savePath: asString(folderTarget.folderPath || ""),
    saveFid: asString(folderTarget.folderId || ""),
    shareFid: asString(selectedFolder?.fileId || ""),
    event: "save_completed",
    cloudType: shareInput.cloud,
    shareCode: shareInput.shareCode,
    folderId: asString(folderTarget.folderId),
    selectedCount: selectedItems.length,
    saveMessage: asString(saveResponse?.message || ""),
    ...customPushParams,
  };
};

const formatSelectedView = (items, cloud, indexes = []) => {
  const list = Array.isArray(items) ? items : [];
  return list.map((item, idx) => ({
    index: indexes[idx] ?? idx,
    resourceName: asString(item?.fileName),
    fileName: asString(item?.fileName),
    folderName: item?.isFolder ? asString(item?.fileName) : "",
    itemType: item?.isFolder ? "folder" : "file",
    cloudType: cloud,
    cloudTypeLabel: toCloudTypeLabel(cloud),
    fileId: asString(item?.fileId),
    isFolder: Boolean(item?.isFolder),
  }));
};

const normalizePluginConfig = (plugin) => {
  if (!plugin || typeof plugin !== "object") {
    return plugin;
  }
  if (plugin.config && typeof plugin.config === "string") {
    try {
      return {
        ...plugin,
        config: JSON.parse(plugin.config),
      };
    } catch {
      return plugin;
    }
  }
  return plugin;
};

const getEnabledPushPluginsForCloud = (plugins, cloud) => {
  const list = Array.isArray(plugins) ? plugins : [];
  return list
    .map(normalizePluginConfig)
    .filter((plugin) => {
      if (!plugin?.enabled) return false;
      if (Number(plugin.operationType) !== 2) return false;
      const pluginCloud = tryNormalizeCloudType(plugin.cloudType);
      return pluginCloud === cloud;
    });
};

const toPushPluginView = (plugins = []) => {
  return (Array.isArray(plugins) ? plugins : []).map((item) => ({
    id: item.id,
    name: item.name,
    description: item.description,
    cloudType: item.cloudType,
    cloudTypeLabel: toCloudTypeLabel(item.cloudType),
  }));
};

const resolvePushPluginSelection = async (client, cloud, pushPluginIdRaw, commandName) => {
  const pluginListResponse = await client.listPlugins();
  const cloudPlugins = getEnabledPushPluginsForCloud(pluginListResponse?.data, cloud);
  const availablePlugins = toPushPluginView(cloudPlugins);

  const pushPluginId = Number(pushPluginIdRaw);
  if (!Number.isInteger(pushPluginId) || pushPluginId <= 0) {
    throw new CliError(`${commandName} 需要合法 --push-plugin-id`, {
      cloudType: cloud,
      availablePlugins,
    });
  }

  const plugin = cloudPlugins.find((item) => Number(item?.id) === pushPluginId);
  if (!plugin) {
    throw new CliError(`${commandName} 的 --push-plugin-id 不在当前网盘可用插件列表中`, {
      cloudType: cloud,
      pushPluginId,
      availablePlugins,
    });
  }

  return {
    pushPluginId,
    plugin,
    availablePlugins,
  };
};

const runTransferFlow = async (client, args, { withPush = false } = {}) => {
  const session = await client.loadSession();
  const shareInput = resolveShareInputWithSession(args, session);
  const folderTarget = await resolveTargetFolder(client, args, shareInput.cloud);
  const selection = await resolveTransferSelection(client, args, shareInput, session);

  const payload = buildSavePayload({
    cloud: shareInput.cloud,
    shareInput,
    shareInfo: selection.shareInfo,
    selectedItems: selection.selectedItems,
    folderId: folderTarget.folderId,
  });

  const saveResponse = await client.save({
    cloud: shareInput.cloud,
    payload,
  });

  await client.updateSession((draft) => {
    draft.lastTransfer = {
      cloud: shareInput.cloud,
      shareCode: shareInput.shareCode,
      receiveCode: shareInput.receiveCode || "",
      shareUrl: shareInput.shareUrl || "",
      folderId: folderTarget.folderId,
      folderPath: folderTarget.folderPath || "",
      direct: folderTarget.direct,
      selectedIndexes: selection.indexes,
      selectedItems: selection.selectedItems,
      pdirFid: selection.pdirFid || "",
      saveMessage: asString(saveResponse?.message || ""),
      resourceContext: session?.currentResourceContext || null,
      savedAt: Date.now(),
    };
    return draft;
  });

  let pushResponse;
  let pushPlugin;
  const pushPluginIdRaw = args["push-plugin-id"];
  if (withPush || pushPluginIdRaw !== undefined) {
    const pushSelection = await resolvePushPluginSelection(
      client,
      shareInput.cloud,
      pushPluginIdRaw,
      withPush ? "save-and-push" : "transfer"
    );
    const pushPluginId = pushSelection.pushPluginId;
    pushPlugin = {
      id: pushSelection.plugin.id,
      name: pushSelection.plugin.name,
      description: pushSelection.plugin.description,
      cloudType: pushSelection.plugin.cloudType,
      cloudTypeLabel: toCloudTypeLabel(pushSelection.plugin.cloudType),
    };

    const builtInParams = buildPushBuiltInParams({
      args,
      session,
      shareInput,
      selectedItems: selection.selectedItems,
      folderTarget,
      saveResponse,
    });

    pushResponse = await client.runPlugin({
      id: pushPluginId,
      builtInParams,
    });
  }

  return {
    action: withPush ? "save-and-push" : "transfer",
    cloudType: shareInput.cloud,
    share: {
      shareCode: shareInput.shareCode,
      receiveCode: shareInput.receiveCode || "",
      shareUrl: shareInput.shareUrl || "",
      pdirFid: selection.pdirFid || "",
    },
    target: {
      folderId: folderTarget.folderId,
      folderPath: folderTarget.folderPath || "",
      direct: folderTarget.direct,
      source: folderTarget.source,
      directDisplay: folderTarget.direct
        ? `直接转存到: ${folderTarget.folderPath || folderTarget.folderId}`
        : "",
    },
    selectedIndexes: selection.indexes,
    selectedItems: selection.selectedItems,
    selectedView: formatSelectedView(selection.selectedItems, shareInput.cloud, selection.indexes),
    selectionSource: selection.selectionSource,
    saveResponse,
    pushPlugin,
    pushResponse,
  };
};

const runPushLastTransfer = async (client, args) => {
  const session = await client.loadSession();
  const lastTransfer = session?.lastTransfer;
  if (!lastTransfer || typeof lastTransfer !== "object") {
    throw new CliError("未找到最近一次转存记录，请先执行 transfer/save");
  }

  const cloud = normalizeCloudType(lastTransfer.cloud || args.cloud || "quark");
  if (asOptionalString(args.cloud) && normalizeCloudType(args.cloud) !== cloud) {
    throw new CliError("push-last-transfer 不允许切换云盘类型，请沿用最近一次转存上下文", {
      lastTransferCloudType: cloud,
    });
  }

  const shareCode = asString(lastTransfer.shareCode);
  if (!shareCode) {
    throw new CliError("最近一次转存记录缺少 shareCode，无法执行 push-last-transfer");
  }

  const selectedItems = Array.isArray(lastTransfer.selectedItems) ? lastTransfer.selectedItems : [];
  if (selectedItems.length === 0) {
    throw new CliError("最近一次转存记录缺少已选资源，无法执行 push-last-transfer");
  }

  const folderId = asString(lastTransfer.folderId);
  if (!folderId) {
    throw new CliError("最近一次转存记录缺少目标目录，无法执行 push-last-transfer");
  }

  const pushSelection = await resolvePushPluginSelection(
    client,
    cloud,
    args["push-plugin-id"],
    "push-last-transfer"
  );
  const pushPluginId = pushSelection.pushPluginId;
  const pushPlugin = {
    id: pushSelection.plugin.id,
    name: pushSelection.plugin.name,
    description: pushSelection.plugin.description,
    cloudType: pushSelection.plugin.cloudType,
    cloudTypeLabel: toCloudTypeLabel(pushSelection.plugin.cloudType),
  };

  const shareInput = {
    cloud,
    shareCode,
    receiveCode: asOptionalString(lastTransfer.receiveCode),
    shareUrl: asOptionalString(lastTransfer.shareUrl),
  };
  const folderTarget = {
    folderId,
    folderPath: asString(lastTransfer.folderPath),
    direct: Boolean(lastTransfer.direct),
    source: "last-transfer",
  };
  const selectedIndexes = Array.isArray(lastTransfer.selectedIndexes) ? lastTransfer.selectedIndexes : [];
  const saveResponse = {
    message: asString(lastTransfer.saveMessage),
  };

  const builtInParams = buildPushBuiltInParams({
    args,
    session,
    resourceContextOverride: lastTransfer.resourceContext || undefined,
    shareInput,
    selectedItems,
    folderTarget,
    saveResponse,
  });

  const pushResponse = await client.runPlugin({
    id: pushPluginId,
    builtInParams,
  });

  return {
    action: "push-last-transfer",
    cloudType: cloud,
    cloudTypeLabel: toCloudTypeLabel(cloud),
    fromLastTransfer: {
      shareCode,
      shareUrl: asString(lastTransfer.shareUrl),
      folderId,
      folderPath: asString(lastTransfer.folderPath),
      direct: Boolean(lastTransfer.direct),
      pdirFid: asString(lastTransfer.pdirFid),
      savedAt: Number(lastTransfer.savedAt || 0),
    },
    selectedIndexes,
    selectedItems,
    selectedView: formatSelectedView(selectedItems, cloud, selectedIndexes),
    pushPlugin,
    pushResponse,
  };
};

const resolveKeywordForCachedSearch = async (client, args, commandName) => {
  const last = await client.getLastSearch();
  const keyword = asOptionalString(args.keyword) || asOptionalString(last?.keyword);
  if (!keyword) {
    throw new CliError(`${commandName} 需要 --keyword（或先执行 search）`);
  }
  return {
    keyword,
    channelId: asOptionalString(args["channel-id"]) || asOptionalString(last?.channelId),
    lastMessageId: asOptionalString(args["last-message-id"]) || asOptionalString(last?.lastMessageId),
  };
};

const formatFolderChildren = (folders = [], cloudType = "") => {
  const cloudTypeLabel = toCloudTypeLabel(cloudType);
  return (Array.isArray(folders) ? folders : []).map((item, index) => ({
    index,
    cid: asString(item?.cid),
    name: asString(item?.name),
    folderName: asString(item?.name),
    itemType: "folder",
    cloudType,
    cloudTypeLabel,
    path: Array.isArray(item?.path) ? item.path : [],
  }));
};

const resolveFolderBrowseChild = (children = [], args) => {
  if (!Array.isArray(children) || children.length === 0) {
    throw new CliError("当前目录没有可进入的子目录");
  }
  if (args["child-index"] !== undefined) {
    const index = Number(args["child-index"]);
    if (!Number.isInteger(index) || index < 0 || index >= children.length) {
      throw new CliError(`无效的 --child-index: ${args["child-index"]}`);
    }
    return children[index];
  }
  const childCid = asOptionalString(args["child-cid"]);
  if (childCid) {
    const found = children.find((item) => asString(item?.cid) === childCid);
    if (!found) {
      throw new CliError(`当前目录未找到 --child-cid: ${childCid}`);
    }
    return found;
  }
  throw new CliError("open 操作需要 --child-index 或 --child-cid");
};

const resolveShareBrowseChild = (items = [], args) => {
  if (!Array.isArray(items) || items.length === 0) {
    throw new CliError("当前目录没有可进入的子目录");
  }
  if (args["child-index"] !== undefined) {
    const index = Number(args["child-index"]);
    if (!Number.isInteger(index) || index < 0 || index >= items.length) {
      throw new CliError(`无效的 --child-index: ${args["child-index"]}`);
    }
    return items[index];
  }
  const childCid = asOptionalString(args["child-cid"]);
  if (childCid) {
    const found = items.find((item) => asString(item?.fileId) === childCid);
    if (!found) {
      throw new CliError(`当前目录未找到 --child-cid: ${childCid}`);
    }
    return found;
  }
  throw new CliError("open 操作需要 --child-index 或 --child-cid");
};

const browseFolders = async (client, args) => {
  const session = await client.loadSession();
  const cloud = resolveCloudTypeFromArgsOrSession(args, session);
  const action = parseAction(args.action, ["init", "open", "back", "current", "root"], "current");
  const rootCid = getCloudRootFolderId(cloud);
  const rootPath = [{ cid: rootCid, name: "根目录" }];

  let context =
    session?.folderBrowse?.cloud === cloud
      ? {
          cloud,
          path: Array.isArray(session.folderBrowse.path) ? session.folderBrowse.path : [...rootPath],
          currentFolders: Array.isArray(session.folderBrowse.currentFolders)
            ? session.folderBrowse.currentFolders
            : [],
        }
      : { cloud, path: [...rootPath], currentFolders: [] };

  if (action === "init" || action === "root") {
    context.path = [...rootPath];
  }

  if (action === "open") {
    if (!Array.isArray(context.currentFolders) || context.currentFolders.length === 0) {
      const currentCid = asString(context.path[context.path.length - 1]?.cid, rootCid);
      const seed = await client.listFolders({ cloud, parentCid: currentCid });
      context.currentFolders = Array.isArray(seed?.data) ? seed.data : [];
    }
    const child = resolveFolderBrowseChild(context.currentFolders, args);
    context.path = [...context.path, { cid: asString(child.cid), name: asString(child.name) }];
  }

  if (action === "back" && context.path.length > 1) {
    context.path = context.path.slice(0, -1);
  }

  const currentCid = asString(context.path[context.path.length - 1]?.cid, rootCid);
  const response = await client.listFolders({ cloud, parentCid: currentCid });
  context.currentFolders = Array.isArray(response?.data) ? response.data : [];
  context.updatedAt = Date.now();

  await client.updateSession((draft) => {
    draft.folderBrowse = context;
    return draft;
  });

  const childList = formatFolderChildren(context.currentFolders, cloud);
  return {
    action: "folders-browse",
    cloud,
    browseAction: action,
    currentFolder: context.path[context.path.length - 1],
    path: context.path,
    pathDisplay: toFolderPathString(context.path),
    children: childList,
    folderView: childList.map((item) => ({
      index: item.index,
      folderName: item.folderName,
      itemType: item.itemType,
      cloudType: item.cloudType,
      cloudTypeLabel: item.cloudTypeLabel,
      cid: item.cid,
    })),
  };
};

const mergeShareMeta = (prevMeta, shareInfo, shareInput) => {
  return {
    pwdId: asString(shareInfo?.pwdId || prevMeta?.pwdId || shareInput.shareCode),
    stoken: asString(shareInfo?.stoken || prevMeta?.stoken || shareInput.receiveCode || ""),
    shareId: shareInfo?.shareId ?? prevMeta?.shareId,
    isFolder: shareInfo?.isFolder ?? prevMeta?.isFolder,
  };
};

const formatShareItems = (items = [], cloudType = "") => {
  const cloudTypeLabel = toCloudTypeLabel(cloudType);
  return (Array.isArray(items) ? items : []).map((item, index) => ({
    index,
    fileId: asString(item?.fileId),
    fileName: asString(item?.fileName),
    resourceName: asString(item?.fileName),
    folderName: item?.isFolder ? asString(item?.fileName) : "",
    fileSize: item?.fileSize,
    fileIdToken: asString(item?.fileIdToken),
    isFolder: Boolean(item?.isFolder),
    itemType: item?.isFolder ? "folder" : "file",
    cloudType,
    cloudTypeLabel,
    etag: asString(item?.etag),
  }));
};

const browseShareFiles = async (client, args) => {
  const session = await client.loadSession();
  const action = parseAction(args.action, ["init", "open", "back", "current", "root"], "current");

  let context = session?.shareBrowse;
  if (action === "init" || action === "root" || !context) {
    const shareInput = resolveShareInputWithSession(args, session);
    const listing = await fetchShareListing(client, { shareInput, pdirFid: "" });
    const currentItems = Array.isArray(listing.shareInfo?.list) ? listing.shareInfo.list : [];
    context = {
      cloud: shareInput.cloud,
      shareInput: {
        cloud: shareInput.cloud,
        shareCode: shareInput.shareCode,
        receiveCode: shareInput.receiveCode || "",
        shareUrl: shareInput.shareUrl || "",
      },
      shareMeta: mergeShareMeta({}, listing.shareInfo, shareInput),
      path: [{ ...SHARE_BROWSE_ROOT }],
      currentPdirFid: "",
      currentItems,
      updatedAt: Date.now(),
    };
  }

  if (action === "open") {
    const child = resolveShareBrowseChild(context.currentItems || [], args);
    if (!child?.isFolder) {
      throw new CliError("只能进入文件夹类型资源");
    }
    const nextPdirFid = asString(child.fileId);
    const listing = await fetchShareListing(client, {
      shareInput: context.shareInput,
      pdirFid: nextPdirFid,
      shareMeta: context.shareMeta || {},
    });
    context = {
      ...context,
      shareMeta: mergeShareMeta(context.shareMeta || {}, listing.shareInfo, context.shareInput),
      path: [...context.path, { fileId: asString(child.fileId), fileName: asString(child.fileName), isFolder: true }],
      currentPdirFid: nextPdirFid,
      currentItems: Array.isArray(listing.shareInfo?.list) ? listing.shareInfo.list : [],
      updatedAt: Date.now(),
    };
  }

  if (action === "back") {
    const nextPath = Array.isArray(context.path) && context.path.length > 1 ? context.path.slice(0, -1) : [{ ...SHARE_BROWSE_ROOT }];
    const pdirFid = asString(nextPath[nextPath.length - 1]?.fileId || "");
    const listing = await fetchShareListing(client, {
      shareInput: context.shareInput,
      pdirFid,
      shareMeta: context.shareMeta || {},
    });
    context = {
      ...context,
      shareMeta: mergeShareMeta(context.shareMeta || {}, listing.shareInfo, context.shareInput),
      path: nextPath,
      currentPdirFid: pdirFid,
      currentItems: Array.isArray(listing.shareInfo?.list) ? listing.shareInfo.list : [],
      updatedAt: Date.now(),
    };
  }

  if (action === "current") {
    const shouldRefresh = Boolean(args.refresh);
    if (shouldRefresh) {
      const listing = await fetchShareListing(client, {
        shareInput: context.shareInput,
        pdirFid: asString(context.currentPdirFid || ""),
        shareMeta: context.shareMeta || {},
      });
      context = {
        ...context,
        shareMeta: mergeShareMeta(context.shareMeta || {}, listing.shareInfo, context.shareInput),
        currentItems: Array.isArray(listing.shareInfo?.list) ? listing.shareInfo.list : [],
        updatedAt: Date.now(),
      };
    }
  }

  await client.updateSession((draft) => {
    draft.shareBrowse = context;
    return draft;
  });

  const itemList = formatShareItems(context.currentItems || [], context.cloud);
  return {
    action: "share-browse",
    cloudType: context.cloud,
    browseAction: action,
    share: context.shareInput,
    currentPdirFid: asString(context.currentPdirFid || ""),
    path: context.path,
    pathDisplay: toSharePathString(context.path),
    summary: {
      total: itemList.length,
      folderCount: itemList.filter((item) => item.isFolder).length,
      fileCount: itemList.filter((item) => !item.isFolder).length,
    },
    items: itemList,
    itemView: itemList.map((item) => ({
      index: item.index,
      resourceName: item.resourceName,
      fileName: item.fileName,
      folderName: item.folderName,
      itemType: item.itemType,
      cloudType: item.cloudType,
      cloudTypeLabel: item.cloudTypeLabel,
      isFolder: item.isFolder,
      fileId: item.fileId,
    })),
  };
};

const selectShareItems = async (client, args) => {
  const session = await client.loadSession();
  const browse = session?.shareBrowse;
  if (!browse || !Array.isArray(browse.currentItems) || browse.currentItems.length === 0) {
    throw new CliError("share-select 需要先执行 share-browse 并确保当前目录有资源");
  }

  const indexes = parseItemIndexes(args["item-indexes"], browse.currentItems.length);
  const selectedItems = indexes.map((index) => browse.currentItems[index]);

  await client.updateSession((draft) => {
    draft.shareSelection = {
      cloud: browse.cloud,
      shareCode: browse.shareInput?.shareCode || "",
      receiveCode: browse.shareInput?.receiveCode || "",
      shareUrl: browse.shareInput?.shareUrl || "",
      pdirFid: browse.currentPdirFid || "",
      path: browse.path || [],
      shareMeta: browse.shareMeta || {},
      selectedIndexes: indexes,
      selectedItems,
      selectedAt: Date.now(),
    };
    return draft;
  });

  return {
    action: "share-select",
    cloudType: browse.cloud,
    shareCode: browse.shareInput?.shareCode || "",
    pdirFid: browse.currentPdirFid || "",
    path: browse.path || [],
    selectedIndexes: indexes,
    selectedItems,
    selectedView: selectedItems.map((item, index) => ({
      index: indexes[index],
      resourceName: asString(item?.fileName),
      fileName: asString(item?.fileName),
      folderName: item?.isFolder ? asString(item?.fileName) : "",
      itemType: item?.isFolder ? "folder" : "file",
      cloudType: browse.cloud,
      cloudTypeLabel: toCloudTypeLabel(browse.cloud),
      fileId: asString(item?.fileId),
      isFolder: Boolean(item?.isFolder),
    })),
  };
};

const pickSearchLinkContext = async (client, args) => {
  const { keyword, channelId, lastMessageId } = await resolveKeywordForCachedSearch(
    client,
    args,
    "select-search-link"
  );
  const searchResult = await resolveSearchChannelsWithCache(client, {
    keyword,
    channelId,
    lastMessageId,
    forceRefresh: Boolean(args["refresh-search"]),
  });
  const matrix = toSearchMatrix(searchResult.channels);
  const candidateIndex = Number(args["candidate-index"]);
  if (!Number.isInteger(candidateIndex) || candidateIndex < 0 || candidateIndex >= matrix.links.length) {
    throw new CliError(`无效 --candidate-index: ${args["candidate-index"]}`, {
      candidateCount: matrix.links.length,
    });
  }

  const link = matrix.links[candidateIndex];
  const resource = matrix.resources[link.resourceIndex];
  const context = {
    keyword,
    searchSource: searchResult.source,
    selectedAt: Date.now(),
    candidateIndex,
    resourceIndex: link.resourceIndex,
    resourceName: resource.resourceName,
    channelName: resource.channelName,
    messageId: resource.messageId,
    title: resource.title,
    content: resource.content,
    cloudLinks: resource.cloudLinks,
    supportSaveLinks: resource.supportSaveLinks,
    selectedLink: {
      cloudType: link.cloudType,
      cloudTypeLabel: toCloudTypeLabel(link.cloudType),
      link: link.link,
      linkIndex: link.linkIndex,
      transferSupported: Boolean(link.transferSupported),
    },
  };

  await client.updateSession((draft) => {
    draft.currentResourceContext = context;
    return draft;
  });

  return {
    action: "select-search-link",
    ...context,
  };
};

const listPushPlugins = async (client, args) => {
  const session = await client.loadSession();
  const cloud = resolveCloudTypeFromArgsOrSession(args, session);
  const response = await client.listPlugins();
  const plugins = getEnabledPushPluginsForCloud(response?.data, cloud);
  return {
    action: "list-push-plugins",
    cloudType: cloud,
    cloudTypeLabel: toCloudTypeLabel(cloud),
    total: plugins.length,
    data: plugins.map((item, index) => ({
      index,
      id: item.id,
      name: item.name,
      description: item.description,
      cloudType: item.cloudType,
      cloudTypeLabel: toCloudTypeLabel(item.cloudType),
      operationType: item.operationType,
      enabled: item.enabled,
    })),
  };
};

const main = async () => {
  const args = parseArgs(process.argv.slice(2));
  const command = (args._[0] || "help").toLowerCase();

  if (command === "help" || command === "--help" || command === "-h") {
    process.stdout.write(`${HELP}\n`);
    return;
  }

  const client = new CloudSaverClient({
    baseUrl: args["base-url"] || DEFAULT_BASE_URL,
    apiPrefix: args["api-prefix"] ?? DEFAULT_API_PREFIX,
    sessionFile: args["session-file"] || DEFAULT_SESSION_FILE,
    username: args.username,
    password: args.password,
  });

  switch (command) {
    case "login": {
      const result = await client.login({ force: true });
      printJson({
        action: "login",
        baseUrl: client.baseUrl,
        apiPrefix: client.apiPrefix,
        sessionFile: client.sessionFile,
        username: result.username,
        expiresAt: result.expiresAt,
      });
      return;
    }

    case "search": {
      const keyword = asOptionalString(args.keyword);
      if (!keyword) {
        throw new CliError("search 需要 --keyword");
      }
      const response = await client.search({
        keyword,
        channelId: asOptionalString(args["channel-id"]),
        lastMessageId: asOptionalString(args["last-message-id"]),
      });
      const channels = Array.isArray(response.data) ? response.data : [];
      const matrix = toSearchMatrix(channels);
      await client.saveLastSearch({
        keyword,
        channelId: asOptionalString(args["channel-id"]) || "",
        lastMessageId: asOptionalString(args["last-message-id"]) || "",
        channels,
      });
      printJson({
        action: "search",
        keyword,
        searchSource: "live",
        summary: summarizeSearch(channels),
        resourceView: matrix.resources.map(buildSearchResourceView),
        candidateView: matrix.links.map(buildSearchLinkView),
        data: channels,
      });
      return;
    }

    case "search-links": {
      const { keyword, channelId, lastMessageId } = await resolveKeywordForCachedSearch(
        client,
        args,
        "search-links"
      );
      const searchResult = await resolveSearchChannelsWithCache(client, {
        keyword,
        channelId,
        lastMessageId,
        forceRefresh: Boolean(args["refresh-search"]),
      });
      const matrix = toSearchMatrix(searchResult.channels);
      const maxLinksRaw = Number(args["max-links"] || 0);
      const maxLinks = Number.isInteger(maxLinksRaw) && maxLinksRaw > 0 ? maxLinksRaw : undefined;
      const links = maxLinks ? matrix.links.slice(0, maxLinks) : matrix.links;
      const resourceView = matrix.resources.map(buildSearchResourceView);
      const candidateView = links.map(buildSearchLinkView);
      printJson({
        action: "search-links",
        keyword,
        searchSource: searchResult.source,
        searchSummary: summarizeSearch(searchResult.channels),
        resourceCount: matrix.resources.length,
        linkCount: links.length,
        resourceView,
        candidateView,
        resources: matrix.resources,
        links,
      });
      return;
    }

    case "select-search-link": {
      const context = await pickSearchLinkContext(client, args);
      printJson(context);
      return;
    }

    case "current-resource": {
      const session = await client.loadSession();
      printJson({
        action: "current-resource",
        data: session?.currentResourceContext || null,
      });
      return;
    }

    case "validate-search-links": {
      const forceRefresh = Boolean(args["refresh-search"]);
      const { keyword, channelId, lastMessageId } = await resolveKeywordForCachedSearch(
        client,
        args,
        "validate-search-links"
      );

      const maxLinksRaw = Number(args["max-links"] || 30);
      const maxLinks = Number.isInteger(maxLinksRaw) && maxLinksRaw > 0 ? maxLinksRaw : 30;

      const searchResult = await resolveSearchChannelsWithCache(client, {
        keyword,
        channelId,
        lastMessageId,
        forceRefresh,
      });
      const channels = searchResult.channels;
      const records = dedupRecordsByLink(toSearchResourceRecords(channels)).slice(0, maxLinks);

      const results = [];
      for (const record of records) {
        const validity = await probeLinkValidity(client, record);
        results.push({
          ...record,
          validity,
        });
      }
      const candidateView = results.map(buildValidatedCandidateView);
      const transferableCandidates = candidateView.filter((item) => item.availableForTransfer);

      printJson({
        action: "validate-search-links",
        keyword,
        maxLinks,
        searchSource: searchResult.source,
        searchSummary: summarizeSearch(channels),
        validationSummary: buildValiditySummary(results),
        candidateView,
        transferableCandidates,
        data: results,
      });
      return;
    }

    case "set-default-folder": {
      const session = await client.loadSession();
      const cloud = resolveCloudTypeFromArgsOrSession(args, session);
      let folderId;
      let folderPath = "";

      if (args["from-browse"]) {
        const browse = session?.folderBrowse;
        if (!browse || browse.cloud !== cloud || !Array.isArray(browse.path) || browse.path.length === 0) {
          throw new CliError("当前无可用目录上下文，请先执行 folders-browse");
        }
        const last = browse.path[browse.path.length - 1];
        folderId = asString(last?.cid);
        folderPath = toFolderPathString(browse.path);
      } else {
        if (args["folder-id"] === undefined) {
          throw new CliError("set-default-folder 需要 --folder-id 或 --from-browse");
        }
        if (typeof args["folder-id"] === "boolean") {
          throw new CliError("--folder-id 缺少值");
        }
        folderId = asString(args["folder-id"]);
        folderPath =
          asOptionalString(args["folder-path"]) || inferFolderPathFromSession(session, cloud, folderId);
      }

      await client.updateSession((draft) => {
        if (!draft.defaultFolders || typeof draft.defaultFolders !== "object") {
          draft.defaultFolders = {};
        }
        draft.defaultFolders[cloud] = {
          folderId,
          folderPath,
          updatedAt: Date.now(),
        };
        return draft;
      });

      printJson({
        action: "set-default-folder",
        cloudType: cloud,
        folderId,
        folderPath,
      });
      return;
    }

    case "get-default-folder": {
      const session = await client.loadSession();
      const cloud = asOptionalString(args.cloud) ? normalizeCloudType(args.cloud) : undefined;
      const defaultFolders =
        session?.defaultFolders && typeof session.defaultFolders === "object" ? session.defaultFolders : {};
      if (cloud) {
        printJson({
          action: "get-default-folder",
          cloudType: cloud,
          data: defaultFolders[cloud] || null,
        });
        return;
      }
      printJson({
        action: "get-default-folder",
        data: defaultFolders,
      });
      return;
    }

    case "clear-default-folder": {
      const session = await client.loadSession();
      const cloud = resolveCloudTypeFromArgsOrSession(args, session);
      await client.updateSession((draft) => {
        if (draft.defaultFolders && typeof draft.defaultFolders === "object") {
          delete draft.defaultFolders[cloud];
        }
        return draft;
      });
      printJson({
        action: "clear-default-folder",
        cloudType: cloud,
      });
      return;
    }

    case "search-channels": {
      const response = await client.searchChannels({
        keyword: asOptionalString(args.keyword),
        channelId: asOptionalString(args["channel-id"]),
      });
      printJson({
        action: "search-channels",
        data: response.data,
      });
      return;
    }

    case "folders": {
      const session = await client.loadSession();
      const cloud = resolveCloudTypeFromArgsOrSession(args, session);
      const response = await client.listFolders({
        cloud,
        parentCid: asOptionalString(args["parent-cid"]),
      });
      const folders = Array.isArray(response?.data) ? response.data : [];
      printJson({
        action: "folders",
        cloud,
        parentCid: asOptionalString(args["parent-cid"]) || "",
        folderView: formatFolderChildren(folders, cloud).map((item) => ({
          index: item.index,
          folderName: item.folderName,
          itemType: item.itemType,
          cloudType: item.cloudType,
          cloudTypeLabel: item.cloudTypeLabel,
          cid: item.cid,
        })),
        data: folders,
      });
      return;
    }

    case "folders-browse": {
      const result = await browseFolders(client, args);
      printJson(result);
      return;
    }

    case "share-info": {
      const session = await client.loadSession();
      const shareInput = resolveShareInputWithSession(args, session);
      const response = await fetchShareListing(client, {
        shareInput,
        pdirFid: asOptionalString(args["pdir-fid"]),
        shareMeta: session?.shareBrowse?.shareMeta || {},
      });
      const list = Array.isArray(response?.shareInfo?.list) ? response.shareInfo.list : [];
      const itemView = formatShareItems(list, shareInput.cloud).map((item) => ({
        index: item.index,
        resourceName: item.resourceName,
        fileName: item.fileName,
        folderName: item.folderName,
        itemType: item.itemType,
        cloudType: item.cloudType,
        cloudTypeLabel: item.cloudTypeLabel,
        isFolder: item.isFolder,
        fileId: item.fileId,
      }));
      printJson({
        action: "share-info",
        cloudType: shareInput.cloud,
        shareInput,
        itemView,
        data: response.shareInfo,
      });
      return;
    }

    case "share-browse": {
      const result = await browseShareFiles(client, args);
      printJson(result);
      return;
    }

    case "share-select": {
      const result = await selectShareItems(client, args);
      printJson(result);
      return;
    }

    case "list-push-plugins": {
      const result = await listPushPlugins(client, args);
      printJson(result);
      return;
    }

    case "transfer":
    case "save": {
      const result = await runTransferFlow(client, args, { withPush: false });
      printJson(result);
      return;
    }

    case "save-and-push": {
      const result = await runTransferFlow(client, args, { withPush: true });
      printJson(result);
      return;
    }

    case "push-last-transfer": {
      const result = await runPushLastTransfer(client, args);
      printJson(result);
      return;
    }

    default:
      throw new CliError(`未知命令: ${command}`);
  }
};

main().catch((error) => {
  const payload = {
    ok: false,
    error: error instanceof Error ? error.message : "unknown error",
    detail: error && typeof error === "object" ? error.detail : undefined,
  };
  process.stderr.write(`${JSON.stringify(payload, null, 2)}\n`);
  process.exit(1);
});
