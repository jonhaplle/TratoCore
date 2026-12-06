const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const servicePath = require.resolve("./publicationSpec.service");

function loadWith(api) {
    const originalLoad = Module._load;
    delete require.cache[servicePath];

    Module._load = function (request, parent, isMain) {
        if (parent?.filename === servicePath && request === "./api.service") {
            return api;
        }
        return originalLoad.call(this, request, parent, isMain);
    };

    try {
        return require(servicePath);
    } finally {
        Module._load = originalLoad;
    }
}

function category(id) {
    return {
        id,
        name: id === "MLB2099" ? "Isqueiros" : "Categoria predita",
        path_from_root: [],
        children_categories: [],
        settings: { max_title_length: 60 }
    };
}

test("categoria confirmada tem prioridade sobre o preditor de título", async () => {
    const chamadas = { predict: 0, categorias: [], atributos: [] };

    const api = {
        async predictCategory() {
            chamadas.predict += 1;
            return [{ category_id: "MLB999999" }];
        },
        async getCategory(id) {
            chamadas.categorias.push(id);
            return category(id);
        },
        async getCategoryAttributes(id) {
            chamadas.atributos.push(id);
            return [{
                id: "BRAND",
                name: "Marca",
                value_type: "string",
                tags: { required: true },
                values: []
            }];
        },
        async getMe() { return { id: 1 }; },
        async getAvailableListingTypes() {
            return { available: [{ id: "gold_pro" }] };
        },
        async getConditionalAttributes() {
            return { required_attributes: [], callbacks: [] };
        }
    };

    const service = loadWith(api);
    const spec = await service.resolve({
        title: "Isqueiro De Bolso Usado Cor Verde",
        sale_price: 20,
        condition: "used",
        ml_category_id: "MLB2099"
    });

    assert.equal(spec.category.id, "MLB2099");
    assert.equal(spec.category_id, "MLB2099");
    assert.equal(chamadas.predict, 0, "não deve reclassificar por título");
    assert.deepEqual(chamadas.categorias, ["MLB2099"]);
    assert.deepEqual(chamadas.atributos, ["MLB2099"]);
});

test("categoria confirmada inválida falha fechado sem usar outra categoria", async () => {
    const api = {
        async predictCategory() {
            return [{ category_id: "MLB999999" }];
        },
        async getCategory(id) {
            return {
                ...category(id),
                children_categories: [{ id: "MLB-CHILD" }]
            };
        },
        async getCategoryAttributes() { return []; },
        async getMe() { return { id: 1 }; },
        async getAvailableListingTypes() { return { available: [] }; },
        async getConditionalAttributes() { return { required_attributes: [] }; }
    };

    const service = loadWith(api);

    await assert.rejects(
        () => service.resolve({
            title: "Isqueiro",
            sale_price: 20,
            condition: "used",
            ml_category_id: "MLB2099"
        }),
        /não é uma categoria folha válida/
    );
});
