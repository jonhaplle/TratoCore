const test = require("node:test");
const assert = require("node:assert/strict");

const { normalizeOverrides, normalizeEmptyGtinRequirement, validateSellerListing } = require("./publishVendedor.service");

test("normaliza overrides em objeto para a lista do item.service", () => {
    const list = normalizeOverrides({
        BRAND: "Samsung",
        COLOR: { value_id: "52049", value_name: "Preto" },
        INTERNAL_MEMORY: "128 GB",
        SELLER_PACKAGE_WEIGHT: { value_struct: { number: 400, unit: "g" } },
        VAZIO: ""
    });

    assert.deepEqual(list, [
        { id: "BRAND", value_name: "Samsung" },
        { id: "COLOR", value_id: "52049", value_name: "Preto" },
        { id: "INTERNAL_MEMORY", value_name: "128 GB" },
        { id: "SELLER_PACKAGE_WEIGHT", value_struct: { number: 400, unit: "g" } }
    ]);
});

test("normaliza overrides em lista e descarta itens sem valor", () => {
    const list = normalizeOverrides([
        { id: "CARRIER", value_id: "298335", value_name: "Claro" },
        { id: "X" },
        null
    ]);

    assert.deepEqual(list, [{ id: "CARRIER", value_id: "298335", value_name: "Claro" }]);
});

test("lista vazia e nulo não quebram", () => {
    assert.deepEqual(normalizeOverrides(null), []);
    assert.deepEqual(normalizeOverrides([]), []);
});

test("substitui GTIN ausente por EMPTY_GTIN_REASON quando a categoria oferece o atributo", () => {
    const spec = {
        attributes: [
            { id: "GTIN", name: "Código universal" },
            {
                id: "EMPTY_GTIN_REASON",
                name: "Motivo de GTIN vazio",
                values: [
                    { id: "17055158", name: "Artesanal" },
                    { id: "17055159", name: "Kit" },
                    { id: "17055160", name: "Não registrado" },
                    { id: "17055161", name: "Outro" }
                ]
            }
        ]
    };

    assert.deepEqual(
        normalizeEmptyGtinRequirement([{ id: "GTIN", name: "Código universal" }, { id: "MATERIAL" }, { id: "GTIN" }], spec),
        ["MATERIAL", "EMPTY_GTIN_REASON"]
    );
});

test("não inventa EMPTY_GTIN_REASON quando a categoria não oferece o atributo", () => {
    assert.deepEqual(
        normalizeEmptyGtinRequirement(["GTIN"], { attributes: [{ id: "GTIN" }] }),
        ["GTIN"]
    );
});

test("preserva pendências que não envolvem GTIN", () => {
    assert.deepEqual(
        normalizeEmptyGtinRequirement(["MATERIAL"], { attributes: [{ id: "EMPTY_GTIN_REASON" }] }),
        ["MATERIAL"]
    );
});


function createPreflightDependencies({ buildError = null, validationError = null } = {}) {
    const spec = {
        category_id: "MLB123",
        category: { name: "Categoria teste" },
        attributes: [
            { id: "GTIN", name: "Código universal", values: [] },
            {
                id: "EMPTY_GTIN_REASON",
                name: "Motivo de GTIN vazio",
                values: [{ id: "17055160", name: "Não registrado" }]
            }
        ]
    };
    return {
        spec,
        dependencies: {
            productService: {
                getById: async () => ({
                    id: 999,
                    title: "Produto de teste",
                    description: "Descrição",
                    sale_price: 100,
                    condition: "used",
                    quantity: 1
                })
            },
            productImageService: {
                getByProductId: async () => [{ id: 1, selected_for_ml: true }]
            },
            apiService: {
                getAccessToken: async () => "token",
                validateItem: async () => {
                    if (validationError) throw validationError;
                    return { status: "valid" };
                }
            },
            itemService: {
                build: async () => {
                    if (buildError) throw buildError;
                    return { attributes: [] };
                }
            },
            shippingService: { resolveShipping: async () => ({ mode: "me1" }) },
            publicationSpecService: { resolve: async () => spec }
        }
    };
}

test("pré-validação converte GTIN estruturado em EMPTY_GTIN_REASON antes da chamada oficial", async () => {
    const { spec, dependencies } = createPreflightDependencies({
        buildError: Object.assign(new Error("Falta atributo"), {
            code: "ML_MISSING_ATTRIBUTES",
            missing: [{ id: "GTIN", name: "Código universal" }]
        })
    });

    const result = await validateSellerListing({
        productId: 999,
        publicationSpec: spec,
        dependencies
    });

    assert.equal(result.valid, false);
    assert.deepEqual(result.missing.map(item => item.id), ["EMPTY_GTIN_REASON"]);
    assert.equal(result.missing[0].values[0].id, "17055160");
});

test("pré-validação converte GTIN ausente retornado pela API oficial", async () => {
    const { spec, dependencies } = createPreflightDependencies({
        validationError: Object.assign(new Error("Missing GTIN"), {
            response: {
                status: 400,
                data: {
                    cause: [{
                        code: "item.attributes.missing_required",
                        message: "The attributes [GTIN] are missing"
                    }]
                }
            }
        })
    });

    const result = await validateSellerListing({
        productId: 999,
        publicationSpec: spec,
        dependencies
    });

    assert.equal(result.valid, false);
    assert.deepEqual(result.missing.map(item => item.id), ["EMPTY_GTIN_REASON"]);
});
