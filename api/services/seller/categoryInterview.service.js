// ======================================================
// TRATOCORE — ENTREVISTA PRÉVIA POR FAMÍLIA
// ======================================================
//
// Camada independente da publicação. Ela decide qual roteiro usar e quais
// perguntas ainda são necessárias, sem substituir os atributos oficiais do
// Mercado Livre.
//
// Nada aqui grava no banco. A persistência continua sendo feita pela
// entrevista existente do Trato Vendedor.

const fs = require("node:fs");
const path = require("node:path");

const CATALOG_PATH = path.join(__dirname, "../../data/categoryInterviewCatalog.json");

function clean(value) {
    return String(value ?? "").trim();
}

function normalize(value) {
    return clean(value)
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
}

let catalogCache = null;

function loadCatalog() {
    if (catalogCache) return catalogCache;
    const raw = fs.readFileSync(CATALOG_PATH, "utf8");
    const parsed = JSON.parse(raw);
    catalogCache = parsed;
    return catalogCache;
}

function textOf(values) {
    return normalize(values.filter(Boolean).join(" "));
}

function scoreFamily(family, text, categoryName) {
    let score = 0;
    for (const keyword of family.keywords || []) {
        const key = normalize(keyword);
        if (key && text.includes(key)) score += key.length >= 5 ? 3 : 2;
    }
    const familyName = normalize(family.name);
    if (familyName && text.includes(familyName)) score += 4;
    if (categoryName && normalize(categoryName).includes(familyName)) score += 4;
    return score;
}

function classifyFamily({ product = {}, identification = {}, observation = "", category = null } = {}) {
    const catalog = loadCatalog();
    const text = textOf([
        product.title,
        product.product_type,
        product.line,
        product.model,
        product.version,
        identification.product_type,
        identification.brand,
        identification.line,
        identification.model,
        observation
    ]);
    const categoryName = clean(category?.name);

    let best = null;
    for (const [id, family] of Object.entries(catalog.families || {})) {
        const score = scoreFamily(family, text, categoryName);
        if (!best || score > best.score) best = { id, family, score };
    }

    if (!best || best.score === 0) {
        return {
            id: "universal",
            name: "Entrevista universal",
            score: 0,
            version: catalog.version
        };
    }

    return {
        id: best.id,
        name: best.family.name,
        score: best.score,
        version: catalog.version
    };
}

function questionOptions(question) {
    return (Array.isArray(question.options) ? question.options : []).map(option => {
        if (option && typeof option === "object") {
            return { value: clean(option.value), label: clean(option.label || option.value) };
        }
        return { value: clean(option), label: clean(option) };
    }).filter(option => option.value);
}

function valueFromAnswer(value) {
    if (value === undefined || value === null) return "";
    if (typeof value === "object") return clean(value.value_name ?? value.value_id ?? value.value_struct?.number);
    return clean(value);
}

function baseKnown({ product = {}, identification = {}, seller = {}, answers = {} } = {}) {
    const known = new Map();

    const add = (field, value, source, confidence = "identified") => {
        const text = clean(value);
        if (!text || known.has(field)) return;
        known.set(field, { field, value: text, source, confidence, status: "identified" });
    };

    add("product_type", product.product_type || identification.product_type, "produto");
    add("brand", product.brand || identification.brand, "produto");
    add("model", product.model || identification.model, "produto");
    add("line", product.line || identification.line, "produto");
    add("version", product.version || identification.version, "produto");
    add("color", product.color || identification.color, "produto");
    add("condition", product.condition || seller.condition, "produto", "confirmed");
    add("capacity", product.capacity || identification.capacity, "produto");
    add("quantity", product.quantity, "produto");

    if (seller.working !== undefined && seller.working !== null) {
        add("working", seller.working ? "true" : "false", "observacao", "confirmed");
    }
    if (Array.isArray(seller.defects) && seller.defects.length) {
        add("defects", seller.defects.join("; "), "observacao", "confirmed");
    }
    if (Array.isArray(seller.accessories) && seller.accessories.length) {
        add("included_items", seller.accessories.join("; "), "observacao", "confirmed");
    }

    for (const [key, value] of Object.entries(answers || {})) {
        const field = String(key)
            .replace(/^PRE_/i, "")
            .replace(/^pre:/i, "")
            .toLowerCase();
        const text = valueFromAnswer(value);
        if (text) known.set(field, { field, value: text, source: "proprietario", confidence: "confirmed", status: "confirmed" });
    }

    return known;
}

function conditionMatches(question, known) {
    const when = question.when;
    if (!when || !when.field) return true;
    const current = known.get(when.field)?.value;
    if (!current) return false;
    if (Array.isArray(when.in)) return when.in.map(normalize).includes(normalize(current));
    if (when.equals !== undefined) return normalize(current) === normalize(when.equals);
    return true;
}

function buildPreInterview({
    product = {},
    identification = {},
    seller = {},
    answers = {},
    observation = "",
    category = null,
    existingQuestions = []
} = {}) {
    const catalog = loadCatalog();
    const family = classifyFamily({ product, identification, observation, category });
    const known = baseKnown({ product, identification, seller, answers });
    const existingFields = new Set(
        (existingQuestions || [])
            .map(question => normalize(
                String(question?.attribute_id || question?.field || "")
                    .replace(/^(?:attribute:|confirm_attribute:|pre:)/i, "")
            ))
            .filter(Boolean)
    );

    const questions = [];
    const seen = new Set();

    const sourceQuestions = [
        ...(Array.isArray(catalog.universal) ? catalog.universal : []),
        ...(family.id !== "universal" && catalog.families?.[family.id]?.questions
            ? catalog.families[family.id].questions
            : [])
    ];

    for (const question of sourceQuestions) {
        const id = clean(question.id);
        if (!id || seen.has(id)) continue;
        seen.add(id);

        if (!conditionMatches(question, known)) continue;

        const existing = known.get(id);
        if (existing) continue;

        const attributeId = id === "working" ? "WORKING" : `PRE_${id.toUpperCase()}`;
        if (existingFields.has(normalize(attributeId)) || existingFields.has(normalize(`pre:${id}`))) continue;
        if ((question.official_ids || []).some(officialId => existingFields.has(normalize(officialId)))) continue;

        questions.push({
            field: `pre:${id}`,
            attribute_id: attributeId,
            pre_interview_id: id,
            question: question.label || id,
            type: question.type || "text",
            required: Boolean(question.required),
            allow_unknown: question.allow_unknown !== false,
            options: questionOptions(question),
            units: Array.isArray(question.units) ? question.units : [],
            official_ids: Array.isArray(question.official_ids) ? question.official_ids : [],
            source: "pre_interview",
            family: family.id
        });
    }

    return {
        family,
        version: catalog.version,
        questions,
        known: [...known.values()],
        ready: questions.every(question => !question.required),
        existing_official_questions: existingQuestions.length
    };
}

module.exports = {
    loadCatalog,
    classifyFamily,
    buildPreInterview
};
