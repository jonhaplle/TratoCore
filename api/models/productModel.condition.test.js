const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const modelPath = require.resolve("./productModel");

function loadWith(db, syncQueue = { async ensureSchema() {} }) {
    const originalLoad = Module._load;
    delete require.cache[modelPath];

    Module._load = function (request, parent, isMain) {
        if (parent?.filename === modelPath) {
            if (request === "../db") return db;
            if (request === "../services/tratocapSyncQueue.service") return syncQueue;
        }
        return originalLoad.call(this, request, parent, isMain);
    };

    try {
        return require(modelPath);
    } finally {
        Module._load = originalLoad;
    }
}

function row(condition) {
    return {
        id: 1,
        title: "Produto teste",
        description: "",
        sale_price: 10,
        quantity: 1,
        condition,
        brand: "",
        model: ""
    };
}

test("getById do model não transforma NULL em usado", async () => {
    for (const [entrada, esperado] of [[null, null], ["used", "used"], ["new", "new"]]) {
        const model = loadWith({ async query() { return { rows: [row(entrada)] }; } });
        const result = await model.getById(1);
        assert.equal(result.condition, esperado);
    }
});

test("create/update do model persistem condição NULL sem fallback", async () => {
    let values = null;
    const db = {
        async query(sql, params) {
            values = params;
            return { rows: [{ id: 1 }] };
        }
    };
    const model = loadWith(db);

    await model.create({ title: "Sem condição" });
    assert.equal(values[14], null);

    await model.update(1, { title: "Sem condição", condition: null });
    assert.equal(values[14], null);

    await model.update(1, { title: "Usado", condition: "used" });
    assert.equal(values[14], "used");
});

test("normalização preserva caminho local e mantém proxy do Drive separada", async () => {
    const produto = {
        id: 1,
        title: "Produto teste",
        description: "",
        sale_price: 10,
        quantity: 1,
        condition: "used",
        brand: "",
        model: "",
        original_url: "/storage/originals/local.jpg",
        thumb_url: null,
        file_name: "local.jpg",
        drive_file_id: "drive-1",
        images: [{
            id: 10,
            original_url: "/storage/originals/local.jpg",
            thumb_url: null,
            file_name: "local.jpg",
            drive_file_id: "drive-1",
            is_main: true,
            sort_order: 1
        }]
    };
    const model = loadWith({
        async query() { return { rows: [produto] }; }
    });

    const result = await model.getById(1);

    assert.equal(result.original_url, "/storage/originals/local.jpg");
    assert.equal(result.thumb_url, "/api/product-images/drive/drive-1");
    assert.equal(result.drive_file_id, "drive-1");
    assert.equal(result.images[0].original_url, "/storage/originals/local.jpg");
    assert.equal(result.images[0].thumb_url, "/api/product-images/drive/drive-1");
    assert.equal(result.images[0].drive_file_id, "drive-1");
});
