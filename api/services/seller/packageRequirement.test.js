// Testes: o Vendedor Automático exige embalagem na publicação (ME2).
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const publishPath = require.resolve("./publishVendedor.service");

function load(stubs, itemStub) {
    const originalLoad = Module._load;
    delete require.cache[publishPath];

    Module._load = function (request, parent, isMain) {
        // Interceptar dependências também durante o carregamento inicial do
        // serviço: o loader original não reaplica o wrapper aos requires filhos.
        if (request === "../ml/item.service") return itemStub;
        if (Object.hasOwn(stubs, request)) return stubs[request];
        return originalLoad.call(this, request, parent, isMain);
    };

    try {
        return require(publishPath);
    } finally {
        Module._load = originalLoad;
    }
}

function validationDependencies(stubs, itemStub) {
    return {
        productService: stubs["../productService"],
        productImageService: stubs["../productImageService"],
        apiService: stubs["../ml/api.service"],
        itemService: itemStub
    };
}

function stubsBase(optionsRecebidas, validationError = null, calls = {}) {
    return {
        "../productService": {
            async getById() {
                return {
                    id: 1,
                    title: "Samsung Galaxy A16 5G",
                    sale_price: 999,
                    quantity: 1,
                    condition: "used",
                    brand: "Samsung",
                    model: "Galaxy A16 5G",
                    ml_item_id: null
                };
            }
        },
        "../productImageService": {
            async getByProductId() {
                return [{ original_url: "/storage/originals/f.jpg", file_name: "f.jpg" }];
            }
        },
        "../ml/api.service": {
            async getAccessToken() { return "token"; },
            async getMe() { return { id: 1 }; },
            async getShippingPreferences() { return { modes: ["me2"] }; },
            async getCategoryShippingPreferences() { return { logistics: [{ mode: "me2" }] }; },
            async validateItem(item) {
                calls.validatedItem = item;
                if (validationError) throw validationError;
                return { ok: true };
            }
        },
        "../ml/mlProduct.service": { async savePublication() {} },
        "../ml/publicationSpec.service": {
            async resolve() {
                return {
                    category_id: "MLB1055",
                    category: { id: "MLB1055", name: "Celulares", settings: { max_title_length: 60 } },
                    listing_type: { id: "gold_pro" },
                    attributes: [],
                    conditionalAttributes: { required_attributes: [] },
                    prediction: { attributes: [] }
                };
            }
        },
        "../ml/similarPackageReference.service": {
            async findPackageReference() { return { found: false, reason: "search_failed" }; }
        }
    };
}

test("publicação do Vendedor Automático liga requirePackageDimensions", async () => {
    const opcoes = [];
    const itemStub = {
        async build(product, pictures, spec, overrides, shipping, options) {
            opcoes.push(options);
            return { category_id: "MLB1055", attributes: [], pictures: [] };
        },
        async uploadPictures() { return [{ id: "PIC" }]; }
    };

    const publish = load(stubsBase(opcoes), itemStub);

    await publish.publishSellerListing({ productId: 1, dryRun: true });

    assert.equal(opcoes.length, 1);
    assert.equal(
        opcoes[0].requirePackageDimensions,
        true,
        "sem isto o ML recusa com missing.seller.package.dimensions"
    );
    assert.equal(opcoes[0].skipPictureUpload, true);
});

test("dry run continua não enviando fotos nem criando anúncio", async () => {
    let uploads = 0;
    let publicados = 0;

    const itemStub = {
        async build() { return { category_id: "MLB1055", attributes: [], pictures: [] }; },
        async uploadPictures() { uploads += 1; return [{ id: "PIC" }]; }
    };

    const stubs = stubsBase([]);
    stubs["../ml/api.service"].publishItem = async () => { publicados += 1; };

    const publish = load(stubs, itemStub);
    const resultado = await publish.publishSellerListing({ productId: 1, dryRun: true });

    assert.equal(uploads, 0, "dry run não envia fotos");
    assert.equal(publicados, 0, "dry run não cria anúncio");
    assert.equal(resultado.published, false);
});

test("validação oficial não publica nem envia fotos", async () => {
    const calls = {};
    const itemStub = {
        async build(product, pictures, spec, overrides, shipping, options) {
            calls.options = options;
            return { category_id: spec.category_id, attributes: [], pictures: [] };
        },
        async uploadPictures() { calls.upload = true; return [{ id: "PIC" }]; }
    };
    const stubs = stubsBase([], null, calls);
    const publish = load(stubs, itemStub);
    const result = await publish.validateSellerListing({
        productId: 1,
        publicationSpec: await stubs["../ml/publicationSpec.service"].resolve(),
        dependencies: validationDependencies(stubs, itemStub)
    });

    assert.equal(result.valid, true);
    assert.equal(calls.validatedItem.category_id, "MLB1055");
    assert.equal(calls.options.requirePackageDimensions, true);
    assert.equal(calls.upload, undefined);
});

test("validação oficial retorna atributos faltantes sem publicar", async () => {
    const validationError = new Error("missing");
    validationError.response = {
        status: 400,
        data: {
            cause: [{ code: "item.attribute.missing_required", message: "The attributes [BRAND] are required" }]
        }
    };
    const calls = {};
    const itemStub = {
        async build(product, pictures, spec) {
            return { category_id: spec.category_id, attributes: [], pictures: [] };
        },
        async uploadPictures() { calls.upload = true; return [{ id: "PIC" }]; }
    };
    const stubs = stubsBase([], validationError, calls);
    const publish = load(stubs, itemStub);
    const result = await publish.validateSellerListing({
        productId: 1,
        publicationSpec: await stubs["../ml/publicationSpec.service"].resolve(),
        dependencies: validationDependencies(stubs, itemStub)
    });

    assert.equal(result.valid, false);
    assert.equal(result.code, "ML_MISSING_ATTRIBUTES");
    assert.ok(result.missing.some(item => item.id === "BRAND"));
    assert.equal(calls.upload, undefined);
});

test("validação oficial aceita warnings isolados sem publicar", async () => {
    const warning = new Error("warning");
    warning.response = {
        status: 400,
        data: {
            cause: [{ type: "warning", code: "shipping.warning", message: "Aviso logístico" }]
        }
    };
    const calls = {};
    const itemStub = {
        async build(product, pictures, spec) {
            return { category_id: spec.category_id, attributes: [], pictures: [] };
        },
        async uploadPictures() { calls.upload = true; return [{ id: "PIC" }]; }
    };
    const stubs = stubsBase([], warning, calls);
    const publish = load(stubs, itemStub);
    const result = await publish.validateSellerListing({
        productId: 1,
        publicationSpec: await stubs["../ml/publicationSpec.service"].resolve(),
        dependencies: validationDependencies(stubs, itemStub)
    });

    assert.equal(result.valid, true);
    assert.equal(result.validation.warnings.length, 1);
    assert.equal(calls.upload, undefined);
});
