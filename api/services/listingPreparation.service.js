const path = require("path");
const fs = require("fs");
const ProductService = require("./productService");
const ProductImageService = require("./productImageService");
const localAI = require("./local-ai.service");
const identificationVendedor = require("./seller/identificationVendedor.service");
const { findCatalogMatch } = require("./catalog.service");
const mlApi = require("./ml/api.service");
const publicationSpecService = require("./ml/publicationSpec.service");
const attributeResolver = require("./ml/attributeResolver.service");
const shippingService = require("./ml/shipping.service");

function median(values) {
    const sorted = values.filter(value => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
    if (!sorted.length) return 0;
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function localImagePath(image) {
    const value = String(image?.original_url || "").trim();
    if (!value || /^https?:\/\//i.test(value)) return null;
    const relative = value.replace(/^\/+/, "");
    const full = path.resolve(__dirname, "../../", relative);
    const storageRoot = path.resolve(__dirname, "../../storage") + path.sep;
    if (!full.startsWith(storageRoot) || !fs.existsSync(full)) return null;
    return full;
}

function productCondition(value) {
    const text = String(value ?? "").trim().toLowerCase();
    return text === "new" || text === "used" ? text : null;
}

function clean(value) {
    return String(value ?? "").trim();
}

async function researchUsedPrice(title, sellerId) {
    if (!title) return { price: 0, comparable_count: 0, basis: "missing_title" };
    try {
        const result = await mlApi.searchSiteItems(title, { condition: "used", limit: 30 });
        const rows = (Array.isArray(result?.results) ? result.results : [])
            .filter(item => item && item.condition === "used")
            .filter(item => Number(item.price) > 0)
            .filter(item => !sellerId || String(item.seller?.id || "") !== String(sellerId));
        const price = rows.length >= 3 ? median(rows.map(item => Number(item.price))) : 0;
        return {
            price: Math.round(price * 100) / 100,
            comparable_count: rows.length,
            basis: rows.length >= 3 ? "median_active_used_listings" : "insufficient_comparables"
        };
    } catch (error) {
        console.warn("[ListingPreparation] Pesquisa de preços indisponível:", error.message);
        return { price: 0, comparable_count: 0, basis: "search_unavailable" };
    }
}

async function prepare(productId, sellerObservation = "") {
    const product = await ProductService.getById(productId);
    if (!product) throw new Error("Produto não encontrado para preparação do anúncio.");
    const images = await ProductImageService.getByProductId(productId);
    const selected = (images || []).filter(image => image.selected_for_ml !== false)
        .sort((a, b) => Number(b.is_main) - Number(a.is_main) || Number(a.sort_order || 0) - Number(b.sort_order || 0));
    if (!selected.length) throw new Error("Produto sem fotos para análise.");

    // A preparação usa o mesmo pipeline multifoto da revisão. Todas as fotos
    // selecionadas são enviadas; o caminho local tem prioridade e o Drive é
    // fallback apenas quando necessário.
    const visual = await identificationVendedor.identify({
        images: selected,
        sellerObservation
    });
    const identification = visual.identification || {};
    const conflicts = Array.isArray(identification.conflicts) ? identification.conflicts : [];
    const evidenceValues = [...new Set(
        (visual.evidence || []).map(item => clean(item.value)).filter(Boolean)
    )];
    const analysis = {
        identification,
        product_type: identification.product_type || "",
        brand: identification.brand || "",
        line: identification.line || "",
        model: identification.model || "",
        generation: identification.generation || "",
        version: identification.version || "",
        color: identification.color || "",
        facts: evidenceValues,
        evidence: visual.evidence || [],
        hypotheses: visual.hypotheses || [],
        cross_check: {
            confirmed: (visual.evidence || [])
                .filter(item => item.strength === "confirmed")
                .map(item => `${item.field}: ${item.value}`),
            contradictions: conflicts.map(item => ({
                field: item.field,
                values: item.values,
                reason: item.reason
            })),
            unresolved: (visual.hypotheses || []).map(item => ({
                field: item.field,
                value: item.value,
                reason: item.reason
            }))
        },
        confidence: Number(visual.confidence?.score || 0),
        catalog_input: {
            product_type: identification.product_type || "",
            brand: identification.brand || "",
            line: identification.line || "",
            model: identification.model || "",
            generation: identification.generation || ""
        },
        attributes: {}
    };
    let catalogMatch = null;
    try {
        catalogMatch = await findCatalogMatch({
            ...(analysis.catalog_input || {}),
            product_type: analysis.product_type || "",
            brand: analysis.brand || "",
            line: analysis.line || "",
            model: analysis.model || "",
            generation: analysis.generation || ""
        });
    } catch (error) {
        console.warn("[ListingPreparation] Catálogo auxiliar indisponível:", error.message);
    }

    const draft = await localAI.buildListing({
        identification,
        facts: analysis.facts || [],
        cross_check: analysis.cross_check || {},
        catalogMatch,
        sellerObservation
    });

    const title = String(draft.title || analysis.title || product.title || "").trim();
    const description = String(draft.description || analysis.description || sellerObservation || "").trim();
    const condition = productCondition(product.condition);
    let priceResearch = {
        price: 0,
        comparable_count: 0,
        basis: condition === "new" ? "new_condition" : "condition_unknown"
    };

    if (condition === "used") {
        const me = await mlApi.getMe();
        priceResearch = await researchUsedPrice(title, me?.id);
    }

    const suggestedPrice = priceResearch.price;

    let category = null;
    let categoryAttributes = [];
    let publicationSpec = null;
    let shipping = null;
    let attributeResolutionError = null;
    const effectivePrice = Number(suggestedPrice || product.sale_price || 0);
    const currentDraft = {
        ...product,
        title,
        description,
        sale_price: effectivePrice,
        condition: condition || ""
    };

    // Respostas confirmadas da entrevista têm precedência sobre a análise
    // visual. A reanálise não pode apagar decisões explícitas do vendedor.
    const previousAttributes = product.ml_attributes && typeof product.ml_attributes === "object"
        ? product.ml_attributes
        : {};
    const attributes = {
        ...(analysis.attributes || {}),
        ...previousAttributes,
        _preparation: {
            condition,
            category_id: null,
            category_name: null,
            price_research: priceResearch,
            analyzed_at: new Date().toISOString()
        }
    };
    const savedOverrides = attributes.entrevista?.atributos &&
        typeof attributes.entrevista.atributos === "object"
        ? attributes.entrevista.atributos
        : {};

    if (effectivePrice > 0) {
        try {
            publicationSpec = await publicationSpecService.resolve(currentDraft);
            category = publicationSpec.category || null;
            categoryAttributes = publicationSpec.attributes || [];
            if (category?.id) {
                shipping = await shippingService.resolveShipping(mlApi, category.id);
            }
        } catch (error) {
            attributeResolutionError = error.message;
            console.warn("[ListingPreparation] Especificação oficial ainda pendente:", error.message);
        }
    } else {
        attributeResolutionError = "Preço válido pendente para consultar a especificação oficial.";
    }

    let requiredMissing = [];
    if (category && publicationSpec && shipping?.mode) {
        try {
            const resolved = attributeResolver.build({
                product: {
                    ...currentDraft,
                    ml_category_id: category.id,
                    ml_attributes: attributes
                },
                categoryAttributes,
                conditionalAttributes: publicationSpec.conditionalAttributes?.required_attributes || [],
                prediction: publicationSpec.prediction,
                overrides: savedOverrides,
                requirePackageDimensions: shipping.mode === "me2"
            });
            requiredMissing = resolved.missing;
            for (const attribute of resolved.attributes) {
                attributes[attribute.id] = {
                    value_id: attribute.value_id,
                    value_name: attribute.value_name,
                    value_struct: attribute.value_struct
                };
            }
        } catch (error) {
            attributeResolutionError = error.message;
            console.warn("[ListingPreparation] Resolução de atributos pendente:", error.message);
        }
    } else if (category && !shipping?.mode) {
        attributeResolutionError = "Modalidade de envio do Mercado Livre não confirmada.";
    }

    attributes._preparation.category_id = category?.id || null;
    attributes._preparation.category_name = category?.name || null;

    const readinessIssues = [];
    if (!title) readinessIssues.push("Título pendente.");
    if (!description) readinessIssues.push("Descrição pendente.");
    if (!condition) readinessIssues.push("Informe se o produto é novo ou usado.");
    if (!(effectivePrice > 0)) readinessIssues.push("Preço válido pendente.");
    if (!publicationSpec || !category || !categoryAttributes.length) {
        readinessIssues.push("Especificação oficial de categoria e atributos do Mercado Livre não confirmada.");
    }
    if (!shipping?.mode) readinessIssues.push("Modalidade de envio do Mercado Livre não confirmada.");
    if (attributeResolutionError) readinessIssues.push(attributeResolutionError);
    if (requiredMissing.length) readinessIssues.push("Existem atributos obrigatórios pendentes.");

    const updated = await ProductService.update(productId, {
        ...product,
        title,
        description,
        sale_price: suggestedPrice || product.sale_price || 0,
        product_type: analysis.product_type || product.product_type || "",
        brand: product.brand || analysis.brand || "",
        line: product.line || analysis.line || "",
        model: product.model || analysis.model || "",
        generation: product.generation || analysis.generation || "",
        version: product.version || analysis.version || "",
        color: product.color || analysis.color || "",
        condition,
        ai_confidence: Number(analysis.confidence || 0),
        ml_attributes: attributes,
        ml_category_id: category?.id || product.ml_category_id || null
    });

    return {
        success: true,
        product: updated,
        images: visual.images,
        ai: visual.ai,
        warnings: visual.warnings || [],
        preparation: {
            status: readinessIssues.length === 0 ? "ready_for_review" : "needs_review",
            readiness_issues: readinessIssues,
            shipping_mode: shipping?.mode || null,
            condition,
            category_id: category?.id || null,
            category_name: category?.name || null,
            category_attributes_loaded: categoryAttributes.length,
            required_attributes_pending: requiredMissing,
            price_research: priceResearch,
            price_requires_manual_review: !suggestedPrice,
            publication_is_manual: true
        },
        analysis: {
            confidence: analysis.confidence || 0,
            facts: analysis.facts || [],
            hypotheses: analysis.hypotheses || [],
            unresolved: analysis.cross_check?.unresolved || [],
            contradictions: analysis.cross_check?.contradictions || []
        }
    };
}

module.exports = { prepare };
