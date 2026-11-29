const test = require("node:test");
const assert = require("node:assert/strict");

const { normalizeOverrides, normalizeEmptyGtinRequirement } = require("./publishVendedor.service");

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
