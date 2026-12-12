// ======================================================
// TRATOCORE — PUBLICAÇÃO DO ANÚNCIO PELO VENDEDOR
// ======================================================
//
// Executa a publicação de um produto JÁ APROVADO na tela de revisão:
//
//   1. resolve a categoria oficial e os atributos exigidos;
//   2. monta o payload do anúncio;
//   3. valida no Mercado Livre (/items/validate) quando o vendedor pede;
//   4. envia as fotos (somente nesse passo, depois da validação);
//   5. cria o anúncio (/items) e grava o vínculo no banco;
//   6. grava a descrição (opcional, não desfaz a publicação).
//
// Apoio ao desenvolvimento: dryRun faz os passos 1 a 2 sem enviar fotos e
// sem criar anúncio. Nunca publica nada em dryRun.

const productService = require("../productService");
const productImageService = require("../productImageService");
const itemService = require("../ml/item.service");
const apiService = require("../ml/api.service");
const tokenService = require("../ml/token.service");
const mlProductService = require("../ml/mlProduct.service");
const attributeRequirements = require("../ml/attributeRequirements.service");
const publicationSpecService = require("../ml/publicationSpec.service");
const shippingService = require("../ml/shipping.service");

function clean(value) {
    return String(value ?? "").trim();
}

function isPictureOnlyValidationError(error) {
    const causes = attributeRequirements.extractValidationCauses(error);
    // Shipping notices such as lost_me1_by_user are warnings; they must not
    // turn the expected picture-only preflight response into a hard failure.
    const blockingCauses = causes.filter(cause =>
        String(cause?.type || "").toLowerCase() !== "warning"
    );
    return Number(error?.response?.status) === 400 &&
        blockingCauses.length > 0 &&
        blockingCauses.every(cause => String(cause?.code || "").toLowerCase().includes("picture"));
}

function isOnlyWarnings(error) {
    const causes = attributeRequirements.extractValidationCauses(error);
    return causes.length > 0 && causes.every(cause =>
        String(cause?.type || "").toLowerCase() === "warning"
    );
}

function missingError(missing, message, suggestions = []) {
    const error = new Error(message || "Informações obrigatórias pendentes para publicar.");
    error.code = "ML_MISSING_ATTRIBUTES";
    error.status = 422;
    error.missing = missing;
    error.suggestions = suggestions;
    return error;
}

/**
 * Quando a validação oficial exige GTIN e a categoria oferece
 * EMPTY_GTIN_REASON, a resposta correta para o vendedor é informar o motivo
 * da ausência do código — nunca inventar ou exigir um GTIN inexistente.
 */
function normalizeEmptyGtinRequirement(missingIds, publicationSpec) {
    const ids = [...new Set((missingIds || []).map(item => String(item?.id ?? item)).filter(Boolean))];
    const definitions = publicationSpec?.attributes || [];
    const hasEmptyReason = definitions.some(item => item?.id === "EMPTY_GTIN_REASON");
    if (!hasEmptyReason || !ids.includes("GTIN")) return ids;
    return [...ids.filter(id => id !== "GTIN"), "EMPTY_GTIN_REASON"];
}

/**
 * Converte a decisão da revisão (attributeOverrides) para a lista de
 * sobreposições que o item.service espera: [{ id, value_id | value_name | value_struct }].
 */
function normalizeOverrides(attributeOverrides) {
    const list = [];

    if (Array.isArray(attributeOverrides)) {
        for (const item of attributeOverrides) {
            if (!item?.id) continue;
            const entry = { id: clean(item.id) };
            if (item.value_id !== undefined && item.value_id !== null && clean(item.value_id)) {
                entry.value_id = clean(item.value_id);
            }
            if (item.value_struct?.number != null && item.value_struct?.unit) {
                entry.value_struct = {
                    number: Number(item.value_struct.number),
                    unit: clean(item.value_struct.unit)
                };
            } else if (item.value_name !== undefined) {
                entry.value_name = clean(item.value_name);
            }
            if (entry.value_id || entry.value_name || entry.value_struct) list.push(entry);
        }
        return list;
    }

    if (attributeOverrides && typeof attributeOverrides === "object") {
        for (const [id, value] of Object.entries(attributeOverrides)) {
            if (value === undefined || value === null || clean(value) === "") continue;

            if (typeof value === "object") {
                const entry = { id: clean(id) };
                if (value.value_id) entry.value_id = clean(value.value_id);
                if (value.value_struct?.number != null && value.value_struct?.unit) {
                    entry.value_struct = {
                        number: Number(value.value_struct.number),
                        unit: clean(value.value_struct.unit)
                    };
                } else if (value.value_name !== undefined) {
                    entry.value_name = clean(value.value_name);
                }
                if (entry.value_id || entry.value_name || entry.value_struct) list.push(entry);
            } else {
                list.push({ id: clean(id), value_name: clean(value) });
            }
        }
    }

    return list;
}

/**
 * Recupera as respostas já persistidas pela entrevista e combina com as
 * respostas explícitas desta chamada. A revisão e a validação precisam usar
 * exatamente a mesma lista.
 */
function combineAttributeOverrides(product, attributeOverrides = {}) {
    const saved = product?.ml_attributes?.entrevista?.atributos;
    const savedObject = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};

    if (Array.isArray(attributeOverrides)) {
        const supplied = {};
        for (const item of attributeOverrides) {
            if (item?.id) supplied[item.id] = item;
        }
        return normalizeOverrides({ ...savedObject, ...supplied });
    }

    return normalizeOverrides({
        ...savedObject,
        ...(attributeOverrides && typeof attributeOverrides === "object" ? attributeOverrides : {})
    });
}

/**
 * Aplica no produto os valores aprovados na revisão antes de montar o
 * payload. Sem isto a validação poderia usar um título/preço/condição e a
 * publicação usar outro.
 */
function buildProductDraft(product, productOverrides = {}) {
    const overrides = productOverrides && typeof productOverrides === "object"
        ? productOverrides
        : {};

    return {
        ...product,
        title: clean(overrides.title) || product.title,
        description: clean(overrides.description) || product.description,
        sale_price: Number(overrides.sale_price || product.sale_price || 0),
        quantity: Math.max(1, Number(overrides.quantity || product.quantity || 1)),
        condition: clean(overrides.condition) || product.condition,
        brand: clean(overrides.brand) || product.brand,
        model: clean(overrides.model) || product.model,
        line: clean(overrides.line) || product.line,
        color: clean(overrides.color) || product.color,
        gtin: clean(overrides.gtin) || product.gtin,
        ml_category_id: clean(overrides.ml_category_id) || product.ml_category_id
    };
}

/**
 * @param {object} params
 * @param {string|number} params.productId
 * @param {object[]|object} [params.attributeOverrides] valores confirmados na revisão
 * @param {boolean} [params.dryRun]                      não envia fotos nem cria anúncio
 * @param {object} [params.publicationSpec]              ficha já resolvida (evita consultar de novo)
 */
/**
 * Valida o anúncio com a API oficial sem enviar fotos nem criar item.
 * Retorna pendências estruturadas para a entrevista; a publicação continua
 * sendo uma ação separada, protegida por aprovação explícita.
 */
async function validateSellerListing({
    productId,
    attributeOverrides = [],
    publicationSpec = null,
    productOverrides = {},
    dependencies = {}
} = {}) {
    // Dependências opcionais permitem testar o preflight sem banco, rede ou
    // efeitos externos. Em produção, os serviços padrão permanecem ativos.
    const products = dependencies.productService || productService;
    const imagesService = dependencies.productImageService || productImageService;
    const api = dependencies.apiService || apiService;
    const items = dependencies.itemService || itemService;
    const shippingResolver = dependencies.shippingService || shippingService;
    const specs = dependencies.publicationSpecService || publicationSpecService;

    const product = await products.getById(productId);
    if (!product) {
        const error = new Error("Produto não encontrado.");
        error.status = 404;
        throw error;
    }
    if (product.ml_item_id) {
        const error = new Error(`Este produto já está publicado no Mercado Livre (${product.ml_item_id}).`);
        error.status = 409;
        throw error;
    }

    const pictures = (await imagesService.getByProductId(productId) || [])
        .filter(picture => picture.selected_for_ml !== false);
    if (!pictures.length) {
        return { valid: false, code: "ML_MISSING_PICTURES", missing: [], message: "Selecione ao menos uma foto." };
    }
    if (pictures.length > 10) {
        const error = new Error("O Mercado Livre permite no máximo 10 imagens por anúncio.");
        error.status = 422;
        throw error;
    }

    const productDraft = buildProductDraft(product, productOverrides);

    await api.getAccessToken();
    const spec = publicationSpec || await specs.resolve(productDraft);
    const shipping = await shippingResolver.resolveShipping(api, spec.category_id);
    if (!shipping?.mode) {
        const error = new Error("Não foi possível confirmar a modalidade de envio do Mercado Livre.");
        error.status = 422;
        error.code = "ML_SHIPPING_UNRESOLVED";
        throw error;
    }

    const overrides = combineAttributeOverrides(product, attributeOverrides);
    let item;
    try {
        item = await items.build(
            productDraft,
            pictures,
            spec,
            overrides,
            shipping,
            { skipPictureUpload: true, requirePackageDimensions: shipping.mode === "me2" }
        );
    } catch (error) {
        if (error.code === "ML_MISSING_ATTRIBUTES" || Array.isArray(error.missing)) {
            const missingIds = normalizeEmptyGtinRequirement(error.missing || [], spec);
            return {
                valid: false,
                code: "ML_MISSING_ATTRIBUTES",
                missing: attributeRequirements.buildMissing(spec, missingIds),
                message: error.message
            };
        }
        throw error;
    }

    try {
        const validation = await api.validateItem(item);
        return {
            valid: true,
            validation,
            category: { id: spec.category_id, name: spec.category?.name || "" },
            shipping: { mode: shipping.mode },
            attributes_checked: (item.attributes || []).map(attribute => attribute.id)
        };
    } catch (error) {
        const missingIds = normalizeEmptyGtinRequirement(
            attributeRequirements.extractMissingIdsFromValidation(error),
            spec
        );
        const missing = missingIds.length
            ? attributeRequirements.buildMissing(spec, missingIds)
            : [];
        if (missing.length) {
            return {
                valid: false,
                code: "ML_MISSING_ATTRIBUTES",
                missing,
                message: "O Mercado Livre ainda exige estas informações."
            };
        }
        if (isOnlyWarnings(error)) {
            return {
                valid: true,
                validation: { warnings: attributeRequirements.extractValidationCauses(error) },
                category: { id: spec.category_id, name: spec.category?.name || "" },
                shipping: { mode: shipping.mode },
                attributes_checked: (item.attributes || []).map(attribute => attribute.id)
            };
        }
        if (isPictureOnlyValidationError(error)) {
            return {
                valid: true,
                validation: { notes: "A validação de atributos passou; a validação final das fotos ocorre após aprovação." },
                category: { id: spec.category_id, name: spec.category?.name || "" },
                shipping: { mode: shipping.mode },
                attributes_checked: (item.attributes || []).map(attribute => attribute.id)
            };
        }
        throw error;
    }
}

async function publishSellerListing({
    productId,
    attributeOverrides = [],
    productOverrides = {},
    descriptionOverride = "",
    dryRun = false,
    publicationSpec = null
} = {}) {
    const product = await productService.getById(productId);
    if (!product) {
        const error = new Error("Produto não encontrado.");
        error.status = 404;
        throw error;
    }

    if (product.ml_item_id) {
        const error = new Error(
            `Este produto já está publicado no Mercado Livre (${product.ml_item_id}).`
        );
        error.status = 409;
        error.ml = {
            id: product.ml_item_id,
            permalink: product.ml_permalink,
            status: product.ml_status
        };
        throw error;
    }

    const pictures = await productImageService.getByProductId(productId);
    if (!pictures || !pictures.length) {
        const error = new Error("O produto não possui fotos. Envie as fotos antes de publicar.");
        error.status = 422;
        error.code = "ML_MISSING_PICTURES";
        throw error;
    }

    await apiService.getAccessToken();

    const productDraft = buildProductDraft(product, productOverrides);
    const spec = publicationSpec || await publicationSpecService.resolve(productDraft);
    const overrides = combineAttributeOverrides(product, attributeOverrides);

    // A modalidade é a mesma resolvida na preparação e na entrevista.
    // Dimensões só são obrigatórias quando a conta e a categoria confirmam ME2.
    const shipping = await shippingService.resolveShipping(apiService, spec.category_id);
    if (!shipping?.mode) {
        const error = new Error("Não foi possível confirmar a modalidade de envio do Mercado Livre.");
        error.status = 422;
        error.code = "ML_SHIPPING_UNRESOLVED";
        throw error;
    }
    const requirePackageDimensions = shipping.mode === "me2";

    // Monta o payload sem enviar fotos. O item.service já lança
    // ML_MISSING_ATTRIBUTES quando falta algo que o ML exige.
    const item = await itemService.build(
        productDraft,
        pictures,
        spec,
        overrides,
        shipping,
        {
            skipPictureUpload: true,
            requirePackageDimensions
        }
    );

    if (dryRun) {
        return {
            success: true,
            dryRun: true,
            published: false,
            item,
            product_id: product.id,
            category: {
                id: spec.category_id,
                name: spec.category?.name || ""
            },
            listing_type_id: spec.listing_type?.id || null,
            attribute_count: (item.attributes || []).length,
            picture_count: pictures.length
        };
    }

    // Validação oficial antes de qualquer upload.
    let validation = null;

    try {
        validation = await apiService.validateItem(item);
    } catch (error) {
        const missingIds = normalizeEmptyGtinRequirement(
            attributeRequirements.extractMissingIdsFromValidation(error),
            spec
        );
        const missing = attributeRequirements.buildMissing(
            spec.attributes,
            missingIds
        );

        if (missing.length) {
            throw missingError(missing, "O Mercado Livre ainda exige estas informações.");
        }

        if (isOnlyWarnings(error)) {
            validation = { warnings: attributeRequirements.extractValidationCauses(error) };
        } else if (isPictureOnlyValidationError(error)) {
            validation = { notes: "Validação sem fotos: o Mercado Livre exige ao menos uma imagem." };
        } else {
            throw error;
        }
    }

    // Envia as fotos agora (a validação de atributos já passou).
    item.pictures = await itemService.uploadPictures(pictures);

    const mlResponse = await apiService.publishItem(item);

    try {
        await mlProductService.savePublication(productId, mlResponse);
    } catch (persistError) {
        persistError.ml = mlResponse;
        throw persistError;
    }

    let descriptionSaved = null;
    let descriptionError = null;

    // A descrição enviada é a APROVADA NA REVISÃO. O texto antigo do cadastro
    // não é usado como fallback: ele pode conter afirmações não confirmadas.
    const descricaoAprovada = clean(descriptionOverride);

    if (descricaoAprovada) {
        try {
            await apiService.createDescription(mlResponse.id, descricaoAprovada);
            descriptionSaved = true;
        } catch (error) {
            descriptionSaved = false;
            descriptionError = error.response?.data || error.message;
        }
    }

    return {
        success: true,
        dryRun: false,
        published: true,
        product_id: product.id,
        ml: mlResponse,
        validation,
        category: {
            id: spec.category_id,
            name: spec.category?.name || ""
        },
        listing_type_id: spec.listing_type?.id || null,
        description_saved: descriptionSaved,
        description_error: descriptionError,
        attributes_sent: (item.attributes || []).map(attribute => attribute.id)
    };
}

module.exports = {
    publishSellerListing,
    validateSellerListing,
    normalizeOverrides,
    normalizeEmptyGtinRequirement
};
