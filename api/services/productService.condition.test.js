const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const servicePath = require.resolve("./productService");

function loadWith(productModel) {
    const originalLoad = Module._load;
    delete require.cache[servicePath];

    Module._load = function (request, parent, isMain) {
        if (parent?.filename === servicePath && request === "../models/productModel") {
            return productModel;
        }
        return originalLoad.call(this, request, parent, isMain);
    };

    try {
        return require(servicePath);
    } finally {
        Module._load = originalLoad;
    }
}

function baseProduct(condition) {
    return {
        id: 1,
        title: "Produto teste",
        description: "",
        sale_price: 10,
        quantity: 1,
        condition,
        sku: "",
        barcode: "",
        status: "NEW",
        product_type: "",
        brand: "",
        line: "",
        model: "",
        generation: "",
        version: "",
        color: "",
        seller_observation: ""
    };
}

test("getById mantém NULL, usado e novo sem fallback", async () => {
    for (const [entrada, esperado] of [[null, null], ["used", "used"], ["new", "new"]]) {
        const service = loadWith({
            async getById() { return baseProduct(entrada); }
        });
        const result = await service.getById(1);
        assert.equal(result.condition, esperado);
    }
});

test("create não transforma condição ausente em usado", async () => {
    let criado = null;
    const service = loadWith({
        async create(product) { criado = product; return product; }
    });

    await service.create({ title: "Sem condição" });
    assert.equal(criado.condition, null);

    await service.create({ title: "Usado", condition: "used" });
    assert.equal(criado.condition, "used");

    await service.create({ title: "Novo", condition: "new" });
    assert.equal(criado.condition, "new");
});

test("update preserva condição existente e aceita NULL explícito", async () => {
    let enviado = null;
    const service = loadWith({
        async getById() { return baseProduct("used"); },
        async update(id, product) { enviado = product; return product; }
    });

    await service.update(1, {});
    assert.equal(enviado.condition, "used");

    await service.update(1, { condition: null });
    assert.equal(enviado.condition, null);

    await service.update(1, { condition: "new" });
    assert.equal(enviado.condition, "new");
});
