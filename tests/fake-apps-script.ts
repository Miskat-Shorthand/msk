import crypto from "node:crypto";
import vm from "node:vm";

import { readText } from "./helpers.ts";

/**
 * Runs apps-script/Code.gs in Node with in-memory stand-ins for the Google
 * services and the few GitHub REST endpoints it uses.
 */

export const CLIENT_ID = "test-client.apps.googleusercontent.com";

type Reply = { status: number; body: unknown };
type FetchOptions = { method?: string; payload?: string; url?: string; headers?: Record<string, string> };

const sha1 = (data: Buffer | string): string => crypto.createHash("sha1").update(data).digest("hex");

/** A tiny git server: blobs, flat trees (path -> blob sha), commits and one branch. */
export class FakeGitHub {
    blobs = new Map<string, Buffer>();
    trees = new Map<string, Map<string, string>>();
    commits = new Map<string, { tree: string; parents: string[]; message: string }>();
    head = "";
    /** Runs right before the branch is moved, to simulate a concurrent push. */
    beforeRefUpdate: (() => void) | null = null;

    constructor(files: Record<string, string | Buffer>) {
        this.push("initial", files);
    }

    addBlob(data: Buffer): string {
        const sha = sha1(Buffer.concat([Buffer.from(`blob ${data.length}\0`), data]));
        this.blobs.set(sha, data);
        return sha;
    }

    addTree(files: Map<string, string>): string {
        const sha = sha1(JSON.stringify([...files].sort()));
        this.trees.set(sha, files);
        return sha;
    }

    addCommit(tree: string, parents: string[], message: string): string {
        const sha = sha1(`${tree}${parents.join()}${message}${this.commits.size}`);
        this.commits.set(sha, { tree, parents, message });
        return sha;
    }

    /** Commit directly, like somebody using git. null deletes a file. */
    push(message: string, changes: Record<string, string | Buffer | null>): void {
        const files = new Map(this.files());
        for (const [path, data] of Object.entries(changes)) {
            if (data === null) files.delete(path);
            else files.set(path, this.addBlob(Buffer.from(data)));
        }
        this.head = this.addCommit(this.addTree(files), this.head ? [this.head] : [], message);
    }

    files(commit = this.head): Map<string, string> {
        return this.trees.get(this.commits.get(commit)?.tree ?? "") ?? new Map();
    }

    read(path: string, commit = this.head): string | null {
        const sha = this.files(commit).get(path);
        return sha === undefined ? null : (this.blobs.get(sha)?.toString("utf8") ?? null);
    }

    request(method: string, path: string, body: any, accept: string): Reply {
        const missing: Reply = { status: 404, body: { message: "Not Found" } };
        if (method === "get" && path === "") return { status: 200, body: { full_name: "test/repo", permissions: { push: true } } };
        if (method === "get" && path === "/git/ref/heads/main") return { status: 200, body: { object: { sha: this.head } } };
        let m = /^\/contents\/(.+)\?ref=(\w+)$/.exec(path);
        if (method === "get" && m) {
            const target = decodeURIComponent(m[1] ?? "");
            const files = this.files(m[2]);
            if (files.has(target)) {
                if (!accept.includes("raw")) throw new Error("only raw file reads are faked");
                return { status: 200, body: JSON.parse(this.read(target, m[2]) ?? "null") };
            }
            const names = new Map<string, { name: string; type: string; sha: string }>();
            for (const [file, sha] of files) {
                if (!file.startsWith(`${target}/`)) continue;
                const [name = "", ...rest] = file.slice(target.length + 1).split("/");
                names.set(name, { name, type: rest.length ? "dir" : "file", sha: rest.length ? "tree" : sha });
            }
            return names.size ? { status: 200, body: [...names.values()] } : missing;
        }
        m = /^\/git\/blobs\/(\w+)$/.exec(path);
        if (method === "get" && m) {
            const data = this.blobs.get(m[1] ?? "");
            // GitHub wraps base64 at 60 columns.
            return data ? { status: 200, body: { content: data.toString("base64").replace(/.{60}/g, "$&\n") } } : missing;
        }
        if (method === "post" && path === "/git/blobs") return { status: 201, body: { sha: this.addBlob(Buffer.from(body.content, "base64")) } };
        m = /^\/git\/commits\/(\w+)$/.exec(path);
        if (method === "get" && m) return { status: 200, body: { tree: { sha: this.commits.get(m[1] ?? "")?.tree } } };
        if (method === "post" && path === "/git/trees") {
            const files = new Map(this.trees.get(body.base_tree));
            for (const entry of body.tree) {
                if (entry.sha === null) {
                    if (!files.delete(entry.path)) return { status: 422, body: { message: `cannot delete ${entry.path}` } };
                } else {
                    const sha = entry.sha ?? this.addBlob(Buffer.from(entry.content));
                    if (!this.blobs.has(sha)) return { status: 422, body: { message: "unknown blob" } };
                    files.set(entry.path, sha);
                }
            }
            return { status: 201, body: { sha: this.addTree(files) } };
        }
        if (method === "post" && path === "/git/commits") return { status: 201, body: { sha: this.addCommit(body.tree, body.parents, body.message) } };
        if (method === "patch" && path === "/git/refs/heads/main") {
            this.beforeRefUpdate?.();
            this.beforeRefUpdate = null;
            if (body.force || !this.commits.get(body.sha)?.parents.includes(this.head)) return { status: 422, body: { message: "Update is not a fast forward" } };
            this.head = body.sha;
            return { status: 200, body: {} };
        }
        throw new Error(`GitHub endpoint not faked: ${method} ${path}`);
    }
}

class FakeBlob {
    data: Buffer;
    type: string;
    name: string;
    constructor(data: unknown, type = "", name = "") {
        this.type = type;
        this.name = name;
        this.data = typeof data === "string" ? Buffer.from(data) : Buffer.from(data as number[]);
    }
    getDataAsString(): string { return this.data.toString("utf8"); }
    getBytes(): number[] { return [...this.data]; }
}

class FakeFile {
    trashed = false;
    blob: FakeBlob;
    constructor(blob: FakeBlob) { this.blob = blob; }
    getName(): string { return this.blob.name; }
    getBlob(): FakeBlob { return this.blob; }
    setContent(text: string): void { this.blob = new FakeBlob(text, this.blob.type, this.blob.name); }
    setTrashed(value: boolean): void { this.trashed = value; }
}

function iterator<T>(items: T[]) {
    let i = 0;
    return { hasNext: () => i < items.length, next: () => items[i++] };
}

class FakeFolder {
    trashed = false;
    description: string | null = null;
    folders: FakeFolder[] = [];
    files: FakeFile[] = [];
    name: string;
    constructor(name: string) { this.name = name; }
    getName(): string { return this.name; }
    getDescription(): string | null { return this.description; }
    setDescription(text: string): void { this.description = text; }
    setTrashed(value: boolean): void { this.trashed = value; }
    createFolder(name: string): FakeFolder { const f = new FakeFolder(name); this.folders.push(f); return f; }
    createFile(blob: FakeBlob): FakeFile { const f = new FakeFile(blob); this.files.push(f); return f; }
    getFolders() { return iterator(this.folders.filter(f => !f.trashed)); }
    getFoldersByName(name: string) { return iterator(this.folders.filter(f => !f.trashed && f.name === name)); }
    getFiles() { return iterator(this.files.filter(f => !f.trashed)); }
}

export type ApiReply = { ok: boolean; code?: string; detail?: string; data?: any };

export class FakeBackend {
    github: FakeGitHub;
    drafts = new FakeFolder("drafts");
    editors: unknown[][];
    log: unknown[][] = [];
    /** Google accounts that can sign in: ID token -> claims. */
    idTokens = new Map<string, Record<string, string>>();
    sandbox: Record<string, any>;

    constructor(files: Record<string, string | Buffer>, editors: unknown[][]) {
        this.github = new FakeGitHub(files);
        this.editors = [["email", "contributor_id", "aktif", "catatan"], ...editors];
        const props: Record<string, string> = {
            GITHUB_TOKEN: "secret-token",
            GOOGLE_CLIENT_ID: CLIENT_ID,
            SESSION_SECRET: "session-secret",
            EDITORS_SHEET_ID: "sheet",
            DRAFTS_FOLDER_ID: "folder",
        };
        const cache = new Map<string, string>();
        const web = (data: Buffer): string => data.toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
        const bytes = (value: unknown): Buffer => (typeof value === "string" ? Buffer.from(value) : Buffer.from(value as number[]));
        const fetchOne = (url: string, options: FetchOptions = {}) => {
            const reply = this.fetch(url, options);
            return { getResponseCode: () => reply.status, getContentText: () => JSON.stringify(reply.body) };
        };
        this.sandbox = {
            console: { error: () => {} },
            Logger: { log: () => {} },
            PropertiesService: { getScriptProperties: () => ({ getProperty: (name: string) => props[name] ?? null }) },
            CacheService: { getScriptCache: () => ({ get: (k: string) => cache.get(k) ?? null, put: (k: string, v: string) => void cache.set(k, v) }) },
            LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
            ContentService: {
                MimeType: { JSON: "json" },
                createTextOutput: (text: string) => ({ text, setMimeType() { return this; } }),
            },
            DriveApp: { getFolderById: () => this.drafts },
            SpreadsheetApp: {
                openById: () => ({
                    getSheets: () => [{ getDataRange: () => ({ getValues: () => this.editors }) }],
                    getSheetByName: () => ({ appendRow: (row: unknown[]) => void this.log.push(row) }),
                }),
            },
            UrlFetchApp: { fetch: fetchOne, fetchAll: (requests: FetchOptions[]) => requests.map(r => fetchOne(r.url ?? "", r)) },
            Utilities: {
                DigestAlgorithm: { SHA_256: "sha256" },
                base64Encode: (v: unknown) => bytes(v).toString("base64"),
                base64EncodeWebSafe: (v: unknown) => web(bytes(v)),
                base64Decode: (text: string) => [...Buffer.from(text, "base64")],
                base64DecodeWebSafe: (text: string) => [...Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64")],
                computeHmacSha256Signature: (text: string, key: string) => [...crypto.createHmac("sha256", key).update(text).digest()],
                computeDigest: (_: string, text: string) => [...crypto.createHash("sha256").update(text).digest()],
                newBlob: (data: unknown, type?: string, name?: string) => new FakeBlob(data, type, name),
            },
        };
        vm.runInNewContext(readText("apps-script/Code.gs"), this.sandbox, { filename: "apps-script/Code.gs" });
    }

    private fetch(url: string, options: FetchOptions): Reply {
        const google = "https://oauth2.googleapis.com/tokeninfo?id_token=";
        if (url.startsWith(google)) {
            const claims = this.idTokens.get(decodeURIComponent(url.slice(google.length)));
            return claims ? { status: 200, body: claims } : { status: 400, body: { error: "invalid_token" } };
        }
        const api = "https://api.github.com/repos/Miskat-Shorthand/msk";
        if (!url.startsWith(api)) throw new Error(`unexpected request to ${url}`);
        if (options.headers?.["Authorization"] !== "Bearer secret-token") return { status: 401, body: { message: "Bad credentials" } };
        return this.github.request(options.method ?? "get", url.slice(api.length), JSON.parse(options.payload ?? "null"), options.headers["Accept"] ?? "");
    }

    /** What the browser gets back from the web app. */
    post(request: unknown): ApiReply {
        const contents = typeof request === "string" ? request : JSON.stringify(request);
        return JSON.parse(this.sandbox["doPost"]({ postData: { contents } }).text) as ApiReply;
    }

    addAccount(email: string, claims: Record<string, string> = {}): string {
        const token = `h.${Buffer.from(email).toString("base64url")}.${this.idTokens.size}`;
        this.idTokens.set(token, {
            iss: "https://accounts.google.com",
            aud: CLIENT_ID,
            exp: String(Math.floor(Date.now() / 1000) + 3600),
            email,
            email_verified: "true",
            ...claims,
        });
        return token;
    }

    signIn(email: string): string {
        const reply = this.post({ action: "login", idToken: this.addAccount(email) });
        if (!reply.ok) throw new Error(`sign-in failed: ${reply.code}`);
        return reply.data.token as string;
    }
}
