const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const servicePath = require.resolve("./mlProduct.service");

function loadWith(pool) {
    const originalLoad = Module._load;
    delete require.cache[servicePath];

    Module._load = function (request, parent, isMain) {
        if (parent?.filename === servicePath && request === "../../db") {
            return pool;
        }
        return originalLoad.call(this, request, parent, isMain);
    };

    try {
        return require(servicePath);
    } finally {
        Module._load = originalLoad;
    }
}

test("savePublication persiste também a resposta oficial do ML", async () => {
    const chamadas = [];
    const pool = {
        async query(sql, params) {
            chamadas.push({ sql, params });
            return { rows: [] };
        }
    };

    const service = loadWith(pool);
    const resposta = {
        id: "MLB123456",
        permalink: "https://produto.mercadolivre.com.br/MLB-123456",
        status: "active",
        category_id: "MLB2099"
    };

    await service.savePublication(212, resposta);

    assert.equal(chamadas.length, 1);
    assert.match(chamadas[0].sql, /ml_publication/);
    assert.equal(chamadas[0].params[0], resposta.id);
    assert.equal(chamadas[0].params[1], resposta.permalink);
    assert.equal(chamadas[0].params[3], 212);
    assert.deepEqual(JSON.parse(chamadas[0].params[4]), resposta);
});
