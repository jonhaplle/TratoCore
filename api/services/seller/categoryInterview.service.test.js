const test = require("node:test");
const assert = require("node:assert/strict");

const service = require("./categoryInterview.service");

test("catálogo contém as 16 famílias e um roteiro universal", () => {
    const catalog = service.loadCatalog();
    assert.equal(catalog.version, "1.0.0");
    assert.equal(Object.keys(catalog.families).length, 16);
    assert.ok(catalog.universal.length > 0);

    for (const [id, family] of Object.entries(catalog.families)) {
        assert.ok(family.name, `família ${id} sem nome`);
        assert.ok(Array.isArray(family.keywords) && family.keywords.length > 0, `família ${id} sem palavras-chave`);
        assert.ok(Array.isArray(family.questions) && family.questions.length > 0, `família ${id} sem perguntas`);
    }
});

test("classifica uma família pelo nome e pelo tipo do produto", () => {
    assert.equal(service.classifyFamily({
        product: { title: "Celulares", product_type: "Smartphone" }
    }).id, "celulares");

    assert.equal(service.classifyFamily({
        product: { title: "PlayStation 3 Slim", product_type: "Console" }
    }).id, "videogames");

    assert.equal(service.classifyFamily({
        product: { title: "Tablet Samsung Galaxy Tab" }
    }).id, "tablets");

    assert.equal(service.classifyFamily({
        product: { title: "Isqueiro de bolso", product_type: "Isqueiro" }
    }).id, "universal");
});

test("preenche o que já foi comprovado e pergunta somente o desconhecido", () => {
    const result = service.buildPreInterview({
        product: {
            title: "Samsung Galaxy A15 5G 128GB",
            product_type: "Celular",
            brand: "Samsung",
            model: "Galaxy A15",
            color: "Preto",
            condition: "used",
            quantity: 1
        },
        identification: { product_type: "Celular", brand: "Samsung", model: "Galaxy A15", color: "Preto" },
        seller: { condition: "used", working: true, defects: [], accessories: [] }
    });

    assert.equal(result.family.id, "celulares");
    assert.ok(result.known.some(item => item.field === "brand" && item.value === "Samsung"));
    assert.ok(result.known.some(item => item.field === "model" && item.value === "Galaxy A15"));
    assert.ok(result.known.some(item => item.field === "condition" && item.value === "used"));
    assert.ok(result.questions.some(item => item.pre_interview_id === "storage"));
    assert.ok(result.questions.some(item => item.pre_interview_id === "locks"));
    assert.ok(!result.questions.some(item => item.pre_interview_id === "working"));
});

test("respostas confirmadas eliminam perguntas da próxima entrevista", () => {
    const first = service.buildPreInterview({
        product: { title: "Samsung Galaxy A15", product_type: "Celular", brand: "Samsung" },
        identification: { product_type: "Celular", brand: "Samsung" },
        seller: { condition: "used", working: true }
    });
    assert.ok(first.questions.some(item => item.pre_interview_id === "storage"));

    const second = service.buildPreInterview({
        product: { title: "Samsung Galaxy A15", product_type: "Celular", brand: "Samsung" },
        identification: { product_type: "Celular", brand: "Samsung" },
        seller: { condition: "used", working: true },
        answers: {
            PRE_STORAGE: { value_name: "128GB", origin: "seller" },
            PRE_LOCKS: { value_name: "Sem bloqueios", origin: "seller" }
        }
    });

    assert.ok(!second.questions.some(item => item.pre_interview_id === "storage"));
    assert.ok(!second.questions.some(item => item.pre_interview_id === "locks"));
    assert.ok(second.known.some(item => item.field === "storage" && item.value === "128GB"));
});

test("não duplica pergunta já coberta por atributo oficial", () => {
    const result = service.buildPreInterview({
        product: { title: "Samsung Galaxy A15", product_type: "Celular", brand: "Samsung" },
        seller: { condition: "used", working: true },
        existingQuestions: [
            { field: "attribute:INTERNAL_MEMORY", attribute_id: "INTERNAL_MEMORY" }
        ]
    });

    assert.ok(!result.questions.some(item => item.pre_interview_id === "storage"));
});

test("pergunta condicional de voltagem depende da alimentação", () => {
    const electric = service.buildPreInterview({
        product: { title: "Ferramenta elétrica", product_type: "Furadeira" },
        seller: { condition: "used", working: true },
        answers: { PRE_POWER_SOURCE: { value_name: "Elétrica" } }
    });
    assert.ok(electric.questions.some(item => item.pre_interview_id === "voltage"));

    const manual = service.buildPreInterview({
        product: { title: "Ferramenta manual", product_type: "Furadeira" },
        seller: { condition: "used", working: true },
        answers: { PRE_POWER_SOURCE: { value_name: "Manual" } }
    });
    assert.ok(!manual.questions.some(item => item.pre_interview_id === "voltage"));
});

test("todas as famílias têm roteiro aplicável", () => {
    const catalog = service.loadCatalog();

    for (const [id, family] of Object.entries(catalog.families)) {
        const result = service.buildPreInterview({
            product: { title: family.name, product_type: family.name },
            seller: { condition: "used", working: true }
        });
        assert.equal(result.family.id, id, `classificação incorreta para ${id}`);
        assert.ok(result.questions.length > 0, `família ${id} sem perguntas aplicáveis`);
    }
});
