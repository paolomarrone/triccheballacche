// Index only metadata. A long history should not load every copy of the score.
function database() {
    return new Promise((resolve, reject) => {
        const open = indexedDB.open("triccheballacche.versions", 1);
        open.onupgradeneeded = () => {
            const db = open.result;
            db.createObjectStore("scores");
            db.createObjectStore("versions").createIndex("document", "document");
        };
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
    });
}

async function transaction(stores, mode, run) {
    const db = await database();
    try {
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(stores, mode);
            tx.onabort = () => reject(tx.error);
            const request = run(tx);
            tx.oncomplete = () => resolve(request.result);
        });
    } finally { db.close(); }
}

export function versionStore(path, url) {
    return {
        path,
        shelf: "documents:" + url.pathname,
        project: url.href.split("#")[0],
        list: doc => transaction("versions", "readonly", tx => tx.objectStore("versions").index("document").getAll(doc)),
        read: (doc, content) => transaction("scores", "readonly", tx => tx.objectStore("scores").get([doc, content])),
        remove: (doc, id) => transaction(["scores", "versions"], "readwrite", tx => {
            tx.objectStore("scores").delete([doc, id]);
            return tx.objectStore("versions").delete([doc, id]);
        }),
        write: (doc, row, source) => transaction(["scores", "versions"], "readwrite", tx => {
            if (source !== undefined) tx.objectStore("scores").put(source, [doc, row.content]);
            return tx.objectStore("versions").put({...row, document: doc}, [doc, row.id]);
        })
    };
}
