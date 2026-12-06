// Teste de integração do fluxo do vendedor (serviços reais, rede simulada).
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const sellerServicePath = require.resolve("./sellerListing.service");
const publishServicePath = require.resolve("./publishVendedor.service");

const CELL_ATTRIBUTES = [
    { id: "BRAND", name: "Marca", value_type: "string", tags: { required: true }, values: [] },
    { id: "MODEL", name: "Modelo", value_type: "string", tags: { required: true }, values: [] },
    { id: "IS_DUAL_SIM", name: "É Dual SIM", value_type: "boolean", tags: { required: true }, values: [{ id: "242085", name: "Sim" }, { id: "242084", name: "Não" }] },
    { id: "COLOR", name: "Cor", value_type: "string", tags: { required: true }, values: [] },
    { id: "MANUFACTURER", name: "Fabricante", value_type: "string", tags: { required: true }, values: [] },
    { id: "CARRIER", name: "Operadora", value_type: "list", tags: { required: true }, values: [{ id: "1", name: "Desbloqueado" }] },
    { id: "ITEM_CONDITION", name: "Condição", value_type: "list", tags: { required: true }, values: [{ id: "2230581", name: "Usado" }] },
    { id: "INTERNAL_MEMORY", name: "Memória interna", value_type: "number_unit", tags: {}, allowed_units: [{ id: "GB" }], default_unit: "GB", values: [] }
];

function makeStubs({ throwsOnValidate = null } = {}) {
    const calls = { publishItem: 0, validate: 0, upload: 0, update: 0, saved: null, description: 0 };

    const product = {
        id: 901,
        title: "Samsung Galaxy A15 128GB Usado",
        description: "**Samsung Galaxy A15 128GB**\n\n• Estado: usado",
        sale_price: 825,
        quantity: 1,
        condition: "used",
        brand: "Samsung",
        model: "Galaxy A15",
        line: "Galaxy",
        color: "Preto",
        ml_item_id: null,
        ml_listing_type: "gold_pro"
    };

    const apiService = {
        async getAccessToken() { return "token"; },
        async getMe() { return { id: 123 }; },
        async getShippingPreferences() { return { modes: ["me2"] }; },
        async getCategoryShippingPreferences() { return { logistics: [{ mode: "me2" }] }; },
        async validateItem(item) {
            calls.validate += 1;
            calls.validatedItem = item;
            if (throwsOnValidate) throw throwsOnValidate;
            return {};
        },
        async publishItem(item) {
            calls.publishItem += 1;
            calls.publishedItem = item;
            return {
                id: "MLB9999999999",
                permalink: "https://produto.mercadolivre.com.br/MLB-9999999999-samsung-galaxy-a15",
                status: "active"
            };
        },
        async createDescription() { calls.description += 1; return { ok: true }; }
    };

    const stubs = {
        "../productService": {
            async getById() { return { ...product }; },
            async update(id, data) { calls.update += 1; calls.updated = data; return { ...product, ...data }; }
        },
        "../productImageService": {
            async getByProductId() {
                return [{ id: 1, original_url: "/storage/originals/foto.jpg", file_name: "foto.jpg", is_main: true }];
            }
        },
        "../ml/publicationSpec.service": {
            async resolve() {
                return {
                    category_id: "MLB1055",
                    category: { id: "MLB1055", name: "Celulares e Smartphones", settings: { max_title_length: 60 }, path_from_root: [{ id: "MLB1055", name: "Celulares e Smartphones" }] },
                    listing_type: { id: "gold_pro" },
                    attributes: CELL_ATTRIBUTES,
                    conditionalAttributes: { required_attributes: [] },
                    prediction: { attributes: [] }
                };
            }
        },
        "../ml/api.service": apiService,
        "../ml/mlProduct.service": {
            async savePublication(productId, ml) { calls.saved = { productId, ml }; }
        },
        "../ml/priceReference.service": {
            async reference() {
                return {
                    query: "Samsung Galaxy A15 128GB",
                    confidence: "none",
                    is_estimate: false,
                    suggested: null,
                    explanation: [],
                    sources: [],
                    references: [],
                    warning: "Sem referência."
                };
            }
        },
        "../ml/token.service": { async refresh() { return "token"; } },
        "./identificationVendedor.service": {
            async identify() {
                return {
                    identification: {},
                    seller: {
                        observation: "Samsung Galaxy A15 usado, funciona",
                        condition: "used",
                        condition_label: "Usado",
                        working: true,
                        incomplete: false,
                        accessories: [],
                        defects: []
                    },
                    evidence: [],
                    hypotheses: [],
                    questions: [],
                    confidence: { score: 0, level: "LOW" },
                    images: { supplied: 1, analyzed: 0 },
                    ai: { ok: false, error: "sem IA no teste" },
                    warnings: []
                };
            }
        }
    };

    const itemStub = {
        async build(productArg, pictures, spec, overrides) {
            calls.buildProduct = productArg;
            calls.buildOverrides = overrides;
            return {
                category_id: spec.category_id,
                price: productArg.sale_price,
                condition: productArg.condition,
                attributes: [
                    { id: "BRAND", value_name: "Samsung" },
                    { id: "MODEL", value_name: "Galaxy A15" }
                ],
                pictures: []
            };
        },
        async uploadPictures() {
            calls.upload += 1;
            return [{ id: "PIC-1" }];
        }
    };

    return { calls, stubs, itemStub, product };
}

function load(stubs, itemStub, failAt = []) {
    const originalLoad = Module._load;
    for (const path of [sellerServicePath, publishServicePath]) delete require.cache[path];

    Module._load = function (request, parent, isMain) {
        if (parent?.filename === sellerServicePath && Object.hasOwn(stubs, request)) {
            if (failAt.some(entry => entry.path === sellerServicePath && entry.request === request)) {
                throw Object.assign(new Error("stub failure"), { code: "STUB" });
            }
            return stubs[request];
        }

        if (parent?.filename === publishServicePath) {
            if (request === "../ml/item.service") return itemStub;
            if (Object.hasOwn(stubs, request)) return stubs[request];
        }

        return originalLoad.call(this, request, parent, isMain);
    };

    try {
        return {
            seller: require(sellerServicePath),
            publish: require(publishServicePath)
        };
    } finally {
        Module._load = originalLoad;
    }
}

test("revisão monta título, descrição, preço e atributos a partir do produto", async () => {
    const { stubs, itemStub } = makeStubs();
    const { seller } = load(stubs, itemStub);

    const review = await seller.buildReview({
        productId: 901,
        sellerObservation: "Samsung Galaxy A15 usado, funciona",
        overrides: { condition: "used", brand: "Samsung", model: "Galaxy A15" }
    });

    assert.equal(review.success, true);
    assert.equal(review.category.id, "MLB1055");
    assert.equal(review.title.value, "Samsung Galaxy A15 128GB Usado");
    assert.match(review.description.value, /Estado: usado/);
    assert.equal(review.price.origin, "seller");
    assert.equal(review.price.value, 825);

    const filled = Object.fromEntries(review.attributes.filled.map(item => [item.id, item.value_name]));
    assert.equal(filled.BRAND, "Samsung");
    assert.equal(filled.ITEM_CONDITION, "Usado");

    // Operadora é exigida e não pode ser inventada: fica pendente.
    assert.ok(review.attributes.pending.some(item => item.id === "CARRIER"));
    assert.equal(review.ready_to_publish, false);
    assert.ok(review.blocked_by.some(text => /atributo/.test(text)));

    // Sugestões de embalagem/catálogo precisam de confirmação explícita.
    assert.ok(review.questions.some(item => item.field === "attribute:SELLER_PACKAGE_HEIGHT"));
    assert.equal(review.interview.unresolved.filter(item => item.id.startsWith("SELLER_PACKAGE_")).length, 4);
    assert.equal(review.interview.validation.ready, false);
});

test("hipóteses deixam de bloquear somente depois de confirmação explícita", async () => {
    const { stubs, itemStub } = makeStubs();
    const { seller } = load(stubs, itemStub);

    const review = await seller.buildReview({
        productId: 901,
        sellerObservation: "Samsung Galaxy A15 usado, funciona",
        overrides: { condition: "used", brand: "Samsung", model: "Galaxy A15" },
        attributeOverrides: {
            SELLER_PACKAGE_HEIGHT: { value_name: "5 cm", value_struct: { number: 5, unit: "cm" } },
            SELLER_PACKAGE_WIDTH: { value_name: "15 cm", value_struct: { number: 15, unit: "cm" } },
            SELLER_PACKAGE_LENGTH: { value_name: "20 cm", value_struct: { number: 20, unit: "cm" } },
            SELLER_PACKAGE_WEIGHT: { value_name: "400 g", value_struct: { number: 400, unit: "g" } }
        }
    });

    assert.equal(review.interview.unresolved.filter(item => item.id.startsWith("SELLER_PACKAGE_")).length, 0);
    assert.ok(!review.questions.some(item => String(item.field).startsWith("attribute:SELLER_PACKAGE_")));
    assert.ok(review.interview.fields.some(item => item.id === "SELLER_PACKAGE_HEIGHT" && item.confirmed));
});

test("identification enviado pela tela entra na revisão", async () => {
    const { stubs, itemStub } = makeStubs();
    const { seller } = load(stubs, itemStub);

    const review = await seller.buildReview({
        productId: 901,
        skipPrice: true,
        identification: { brand: "Infinix", model: "Smart 9", color: "Azul" }
    });

    assert.equal(review.identification.brand, "Infinix");
    assert.equal(review.identification.model, "Smart 9");
    assert.equal(review.identification.color, "Azul");
});

test("pergunta de marca não é duplicada entre identificação e atributo oficial", async () => {
    const { stubs, product, itemStub } = makeStubs();
    stubs["../productService"].getById = async () => ({
        ...product,
        brand: "",
        model: ""
    });
    stubs["./identificationVendedor.service"].identify = async () => ({
        identification: {},
        seller: { observation: "", condition: "used", working: null, accessories: [], defects: [] },
        evidence: [],
        hypotheses: [],
        questions: [{ field: "brand", question: "Qual é a marca do produto?", options: [] }],
        confidence: { score: 0, level: "LOW" },
        images: { supplied: 1, analyzed: 0 },
        ai: { ok: false, error: "simulado" },
        warnings: []
    });

    const { seller } = load(stubs, itemStub);
    const review = await seller.buildReview({
        productId: 901,
        sellerObservation: "Produto usado",
        overrides: { condition: "used" }
    });

    const marcas = review.questions.filter(question =>
        question.attribute_id === "BRAND" || question.field === "brand"
    );

    assert.equal(marcas.length, 1);
    assert.equal(marcas[0].attribute_id, "BRAND", "a pergunta oficial com opções deve prevalecer");
});

test("categoria é resolvida mesmo sem preço; preço continua pendente", async () => {
    const { stubs, product, itemStub } = makeStubs();
    stubs["../productService"].getById = async () => ({
        ...product,
        title: "Smartphone Infinix Smart 9 Usado",
        sale_price: 0,
        brand: "Infinix",
        model: "Smart 9"
    });

    const { seller } = load(stubs, itemStub);
    const review = await seller.buildReview({
        productId: 901,
        skipPrice: true,
        overrides: { condition: "used", brand: "Infinix", model: "Smart 9" }
    });

    assert.equal(review.category.id, "MLB1055");
    assert.ok(review.questions.some(question => question.field === "sale_price"));
});

test("GTIN pendente vira EMPTY_GTIN_REASON na revisão", async () => {
    const { stubs, itemStub } = makeStubs();
    stubs["../ml/publicationSpec.service"].resolve = async () => ({
        category_id: "MLB1055",
        category: { id: "MLB1055", name: "Celulares", settings: { max_title_length: 60 }, path_from_root: [] },
        listing_type: { id: "gold_pro" },
        attributes: [
            { id: "GTIN", name: "GTIN", value_type: "string", tags: { required: true }, values: [] },
            {
                id: "EMPTY_GTIN_REASON",
                name: "Motivo de GTIN vazio",
                value_type: "list",
                tags: { required: true },
                values: [{ id: "17055160", name: "Não registrado" }]
            }
        ],
        conditionalAttributes: { required_attributes: [] },
        prediction: { attributes: [] }
    });

    const { seller } = load(stubs, itemStub);
    const review = await seller.buildReview({
        productId: 901,
        skipPrice: true,
        overrides: { condition: "used", brand: "Samsung", model: "Galaxy A15" }
    });

    assert.ok(review.attributes.pending.some(item => item.id === "EMPTY_GTIN_REASON"));
    assert.ok(!review.attributes.pending.some(item => item.id === "GTIN"));
    assert.ok(review.questions.some(item => item.attribute_id === "EMPTY_GTIN_REASON"));
});

test("condição NULL gera pergunta e não é preenchida como usada", async () => {
    const { stubs, product, itemStub } = makeStubs();
    stubs["../productService"].getById = async () => ({ ...product, condition: null });
    stubs["./identificationVendedor.service"].identify = async () => ({
        identification: {},
        seller: { observation: "", condition: "", working: null, accessories: [], defects: [] },
        evidence: [],
        hypotheses: [],
        questions: [],
        confidence: { score: 0, level: "LOW" },
        images: { supplied: 3, analyzed: 3 },
        ai: { ok: true, provider: "simulado", error: null },
        warnings: []
    });

    const { seller } = load(stubs, itemStub);
    const review = await seller.buildReview({ productId: 901, skipPrice: true });

    const perguntasCondicao = review.questions.filter(item =>
        item.attribute_id === "ITEM_CONDITION" || item.field === "condition"
    );
    assert.equal(perguntasCondicao.length, 1);
    assert.equal(review.attributes.filled.some(item => item.id === "ITEM_CONDITION"), false);
    assert.ok(review.attributes.pending.some(item => item.id === "ITEM_CONDITION"));
});

test("resposta de condição persistida é confirmada e remove a pergunta", async () => {
    const { stubs, product, itemStub } = makeStubs();
    stubs["../productService"].getById = async () => ({
        ...product,
        condition: null,
        ml_attributes: {
            entrevista: {
                atributos: {
                    ITEM_CONDITION: { value_name: "Usado" }
                }
            }
        }
    });
    stubs["./identificationVendedor.service"].identify = async () => ({
        identification: {},
        seller: { observation: "", condition: "", working: null, accessories: [], defects: [] },
        evidence: [],
        hypotheses: [],
        questions: [],
        confidence: { score: 0, level: "LOW" },
        images: { supplied: 3, analyzed: 3 },
        ai: { ok: true, provider: "simulado", error: null },
        warnings: []
    });

    const { seller } = load(stubs, itemStub);
    const review = await seller.buildReview({ productId: 901, skipPrice: true });

    const conditionFilled = review.attributes.filled.find(item => item.id === "ITEM_CONDITION");
    assert.equal(conditionFilled.value_name, "Usado");
    assert.equal(conditionFilled.origin, "seller");
    assert.equal(conditionFilled.confidence, "confirmed");
    assert.equal(review.questions.some(item => item.attribute_id === "ITEM_CONDITION" || item.field === "condition"), false);
});

test("conflito visual bloqueia a revisão e vira pergunta", async () => {
    const { stubs, product, itemStub } = makeStubs();
    stubs["../productService"].getById = async () => ({ ...product, brand: "", model: "" });
    stubs["./identificationVendedor.service"].identify = async () => ({
        identification: {},
        seller: { observation: "", condition: "used", working: null, accessories: [], defects: [] },
        evidence: [],
        hypotheses: [],
        conflicts: [{ field: "brand", values: ["SONY", "Samsung"], reason: "Fotos divergentes." }],
        questions: [{
            field: "confirm_attribute:brand",
            attribute_id: "BRAND",
            question: "As fotos divergem sobre marca. Qual é o valor correto?",
            options: [{ value: "SONY", label: "SONY" }, { value: "Samsung", label: "Samsung" }],
            source: "photo_conflict"
        }],
        confidence: { score: 0, level: "LOW" },
        images: { supplied: 2, analyzed: 2 },
        ai: { ok: true, provider: "simulado", error: null },
        warnings: []
    });

    const { seller } = load(stubs, itemStub);
    const review = await seller.buildReview({ productId: 901, skipPrice: true });

    assert.equal(review.identification.conflicts.length, 1);
    assert.ok(review.questions.some(item => item.attribute_id === "BRAND" && item.source === "photo_conflict"));
    assert.ok(review.blocked_by.some(item => /divergiram/.test(item)));
});

test("valor explícito do vendedor resolve conflito visual", async () => {
    const { stubs, product, itemStub } = makeStubs();
    stubs["../productService"].getById = async () => ({ ...product, brand: "", model: "" });
    stubs["./identificationVendedor.service"].identify = async () => ({
        identification: {},
        seller: { observation: "", condition: "used", working: null, accessories: [], defects: [] },
        evidence: [],
        hypotheses: [],
        conflicts: [{ field: "brand", values: ["SONY", "Samsung"], reason: "Fotos divergentes." }],
        questions: [{
            field: "confirm_attribute:brand",
            attribute_id: "BRAND",
            question: "As fotos divergem sobre marca. Qual é o valor correto?",
            options: [{ value: "SONY", label: "SONY" }, { value: "Samsung", label: "Samsung" }],
            source: "photo_conflict"
        }],
        confidence: { score: 0, level: "LOW" },
        images: { supplied: 2, analyzed: 2 },
        ai: { ok: true, provider: "simulado", error: null },
        warnings: []
    });

    const { seller } = load(stubs, itemStub);
    const review = await seller.buildReview({
        productId: 901,
        skipPrice: true,
        overrides: { brand: "SONY" }
    });

    assert.deepEqual(review.identification.conflicts, []);
    assert.equal(review.questions.some(item => item.attribute_id === "BRAND" && item.source === "photo_conflict"), false);
    assert.equal(review.blocked_by.some(item => /divergiram/.test(item)), false);
});

test("publicar sem aprovação explícita é recusado", async () => {
    const { stubs, itemStub, calls } = makeStubs();
    const { seller } = load(stubs, itemStub);

    await assert.rejects(
        () => seller.publish({ productId: 901, approve: false }),
        error => error.code === "ML_APPROVAL_REQUIRED" && error.status === 428
    );

    assert.equal(calls.publishItem, 0);
    assert.equal(calls.upload, 0);
});

test("publicação aprovada valida, envia foto uma vez e retorna link e ID", async () => {
    const { stubs, itemStub, calls } = makeStubs();
    const { seller } = load(stubs, itemStub);

    const result = await seller.publish({
        productId: 901,
        approve: true,
        overrides: {
            title: "Samsung Galaxy A15 128GB Usado",
            description: "Descrição aprovada",
            sale_price: 800,
            condition: "used"
        },
        identification: { brand: "Samsung", model: "Galaxy A15", color: "Preto" },
        attributeOverrides: [
            { id: "CARRIER", value_id: "1", value_name: "Desbloqueado" }
        ]
    });

    assert.equal(calls.update, 1, "o cadastro do produto deve persistir o que foi aprovado");
    assert.equal(calls.validate, 1);
    assert.equal(calls.upload, 1);
    assert.equal(calls.publishItem, 1);
    assert.equal(result.published, true);
    assert.equal(result.item_id, "MLB9999999999");
    assert.match(result.permalink, /mercadolivre\.com\.br/);
    assert.equal(calls.saved.ml.id, "MLB9999999999");
    assert.equal(calls.description, 1);

    // Overrides chegam ao item.service no formato aceito.
    assert.deepEqual(calls.buildOverrides, [
        { id: "CARRIER", value_id: "1", value_name: "Desbloqueado" }
    ]);
    assert.equal(calls.buildProduct.title, "Samsung Galaxy A15 128GB Usado");
    assert.equal(calls.buildProduct.sale_price, 800);
    assert.equal(calls.buildProduct.condition, "used");
});

test("dry run não envia fotos nem cria anúncio", async () => {
    const { stubs, itemStub, calls } = makeStubs();
    const { seller } = load(stubs, itemStub);

    const result = await seller.publish({
        productId: 901,
        approve: true,
        dryRun: true,
        overrides: { title: "Samsung Galaxy A15", sale_price: 800, condition: "used" }
    });

    assert.equal(result.dryRun, true);
    assert.equal(result.published, false);
    assert.equal(calls.upload, 0);
    assert.equal(calls.publishItem, 0);
    assert.equal(calls.validate, 0);
    assert.equal(result.item.category_id, "MLB1055");
});

test("publicação usa as respostas persistidas e os valores aprovados", async () => {
    const { stubs, product, itemStub, calls } = makeStubs();
    stubs["../productService"].getById = async () => ({
        ...product,
        ml_attributes: {
            entrevista: {
                atributos: {
                    CARRIER: { value_id: "1", value_name: "Desbloqueado" }
                }
            }
        }
    });

    const { seller } = load(stubs, itemStub);
    const result = await seller.publish({
        productId: 901,
        approve: true,
        dryRun: true,
        overrides: {
            title: "Samsung Galaxy A15 128GB Usado",
            sale_price: 800,
            condition: "used"
        },
        identification: { brand: "Samsung", model: "Galaxy A15" }
    });

    assert.equal(result.dryRun, true);
    assert.equal(calls.buildProduct.title, "Samsung Galaxy A15 128GB Usado");
    assert.equal(calls.buildProduct.sale_price, 800);
    assert.deepEqual(calls.buildOverrides, [
        { id: "CARRIER", value_id: "1", value_name: "Desbloqueado" }
    ]);
});

test("payload de publicação e payload validado recebem os mesmos dados", async () => {
    const { stubs, itemStub } = makeStubs();
    const builds = [];
    const originalBuild = itemStub.build;
    itemStub.build = async function(productArg, pictures, spec, overrides, shipping, options) {
        builds.push({
            title: productArg.title,
            sale_price: productArg.sale_price,
            condition: productArg.condition,
            overrides
        });
        return originalBuild.call(this, productArg, pictures, spec, overrides, shipping, options);
    };

    const { seller } = load(stubs, itemStub);
    const overrides = {
        title: "Samsung Galaxy A15 128GB Usado",
        sale_price: 800,
        condition: "used"
    };
    const identification = { brand: "Samsung", model: "Galaxy A15" };
    const attributeOverrides = [{ id: "CARRIER", value_id: "1", value_name: "Desbloqueado" }];

    await seller.publish({
        productId: 901,
        approve: true,
        dryRun: true,
        overrides,
        identification,
        attributeOverrides
    });
    await seller.validate({
        productId: 901,
        productOverrides: {
            title: overrides.title,
            sale_price: overrides.sale_price,
            condition: overrides.condition,
            brand: identification.brand,
            model: identification.model
        },
        attributeOverrides
    });

    assert.equal(builds.length, 2);
    assert.deepEqual(builds[0], builds[1]);
});

test("validação do ML com atributo faltando vira pedido de informação, sem publicar", async () => {
    const validationError = new Error("missing");
    validationError.response = {
        status: 400,
        data: {
            cause: [{ code: "item.attribute.missing_required", message: "The attributes [CARRIER] are required" }]
        }
    };

    const { stubs, itemStub, calls } = makeStubs({ throwsOnValidate: validationError });
    const { seller } = load(stubs, itemStub);

    await assert.rejects(
        () => seller.publish({
            productId: 901,
            approve: true,
            overrides: { title: "Samsung Galaxy A15", sale_price: 800, condition: "used" }
        }),
        error => error.code === "ML_MISSING_ATTRIBUTES" && error.missing.some(item => item.id === "CARRIER")
    );

    assert.equal(calls.publishItem, 0);
    assert.equal(calls.upload, 0);
});

test("produto já publicado não é publicado de novo", async () => {
    const { stubs, itemStub, calls } = makeStubs();
    stubs["../productService"].getById = async () => ({
        id: 901,
        title: "x",
        sale_price: 10,
        ml_item_id: "MLB1",
        ml_permalink: "https://produto.mercadolivre.com.br/MLB-1",
        ml_status: "active"
    });

    const { publish } = load(stubs, itemStub);

    await assert.rejects(
        () => publish.publishSellerListing({ productId: 901, dryRun: true }),
        error => error.status === 409 && error.ml.id === "MLB1"
    );

    assert.equal(calls.publishItem, 0);
});

test("revisão sem ME2 não exige medidas da embalagem", async () => {
    const { stubs, itemStub } = makeStubs();
    stubs["../ml/api.service"].getShippingPreferences = async () => ({ modes: ["me1"] });
    stubs["../ml/api.service"].getCategoryShippingPreferences = async () => ({ logistics: [{ mode: "me1" }] });
    const { seller } = load(stubs, itemStub);

    const review = await seller.buildReview({
        productId: 901,
        sellerObservation: "Samsung Galaxy A15 usado, funciona",
        overrides: { condition: "used", brand: "Samsung", model: "Galaxy A15" }
    });

    assert.equal(review.shipping.mode, "me1");
    assert.equal(review.questions.some(item => String(item.attribute_id || "").startsWith("SELLER_PACKAGE_")), false);
});

test("revisão bloqueia prontidão quando não consegue confirmar a modalidade de envio", async () => {
    const { stubs, itemStub } = makeStubs();
    stubs["../ml/api.service"].getCategoryShippingPreferences = async () => ({ logistics: [{ mode: "me2" }] });
    stubs["../ml/api.service"].getShippingPreferences = async () => ({ modes: ["me1"] });
    const { seller } = load(stubs, itemStub);

    const review = await seller.buildReview({
        productId: 901,
        sellerObservation: "Samsung Galaxy A15 usado, funciona",
        overrides: { condition: "used", brand: "Samsung", model: "Galaxy A15" }
    });

    assert.equal(review.shipping.mode, null);
    assert.equal(review.ready_to_publish, false);
    assert.ok(review.blocked_by.some(item => /modalidade de envio/i.test(item)));
});

