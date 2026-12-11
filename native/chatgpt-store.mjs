import {createCipheriv, createDecipheriv, randomBytes, randomUUID} from "node:crypto";
import {existsSync, mkdirSync} from "node:fs";
import {dirname} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {ChatError} from "./chatgpt-auth.mjs";

// A token set can exceed the Windows credential size limit. Keep only the encryption key
// in the system keyring. The database holds a stable host ID and authenticated ciphertext.
function seal(value, host, key) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(host));
    const data = cipher.update(value);
    return Buffer.concat([iv, data, cipher.final(), cipher.getAuthTag()]);
}

function unseal(data, host, key) {
    try {
        const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
        cipher.setAAD(Buffer.from(host));
        cipher.setAuthTag(data.subarray(-16));
        return Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString();
    } catch { throw new ChatError("Cannot unlock the saved ChatGPT accounts."); }
}

// Hold the write lock across token rotation, including requests from another GUI process.
// Commit before starting inference so a cancelled stream cannot lose a new refresh token.
export async function withAccounts(file, create, unlock, action) {
    if (!file) throw new ChatError("No user configuration directory.");
    if (create) mkdirSync(dirname(file), {recursive: true, mode: 0o700});
    else if (!existsSync(file)) return action(null, {profiles: []});
    const db = new DatabaseSync(file);
    try {
        db.exec("PRAGMA busy_timeout = 5000");
        if (create) {
            db.exec("CREATE TABLE IF NOT EXISTS login (id INTEGER PRIMARY KEY, host TEXT NOT NULL, data BLOB)");
            db.prepare("INSERT OR IGNORE INTO login (id, host) VALUES (1, ?)").run("urn:uuid:" + randomUUID());
        }
        db.exec("BEGIN IMMEDIATE");
        const {host, data} = db.prepare("SELECT host, data FROM login WHERE id = 1").get();
        if (!data && !create) return action(host, {profiles: []});
        const key = Buffer.from(await unlock(data ? "" : randomBytes(32).toString("base64url")), "base64url");
        if (key.length !== 32) throw new ChatError("Unlock the system keyring to use ChatGPT.");
        const before = data && unseal(data, host, key);
        const accounts = before ? JSON.parse(before) : {profiles: []};
        const result = await action(host, accounts);
        const after = JSON.stringify(accounts);
        if (before !== after)
            db.prepare("UPDATE login SET data = ? WHERE id = 1").run(seal(after, host, key));
        db.exec("COMMIT");
        return result;
    } catch (error) {
        if (error.errcode === 5) throw new ChatError("ChatGPT is busy in another editor.");
        throw error;
    } finally { db.close(); }
}
