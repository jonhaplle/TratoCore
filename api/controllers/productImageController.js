const ProductImageService = require("../services/productImageService");

// ======================================================
// CADASTRAR IMAGEM
// ======================================================

async function create(req, res) {

    try {

        const image = await ProductImageService.create(req.body);

        return res.status(201).json({

            success: true,
            message: "Imagem cadastrada com sucesso.",
            data: image

        });

    }

    catch (err) {

        console.error(err);

        return res.status(500).json({

            success: false,
            message: err.message

        });

    }

}

// ======================================================
// LISTAR IMAGENS DO PRODUTO
// ======================================================

async function getByProductId(req, res) {

    try {

        const images = await ProductImageService.getByProductId(
            req.params.productId
        );

        const withStorageUrls = images.map(image => {
            // URLs HTTPS do Cloudinary são permanentes e têm prioridade.
            if (image.storage_provider === "cloudinary" && image.original_url) return image;
            // Compatibilidade com registros antigos armazenados no Google Drive.
            if (!image.drive_file_id) return image;
            const driveUrl = `/api/product-images/drive/${encodeURIComponent(image.drive_file_id)}`;
            return { ...image, original_url: driveUrl, thumb_url: driveUrl };
        });

        return res.status(200).json(withStorageUrls);

    }

    catch (err) {

        console.error(err);

        return res.status(500).json({

            success: false,
            message: err.message

        });

    }

}

// ======================================================
// IMAGEM PRINCIPAL
// ======================================================

async function getMainImage(req, res) {

    try {

        const image = await ProductImageService.getMainImage(
            req.params.productId
        );

        return res.status(200).json(image);

    }

    catch (err) {

        console.error(err);

        return res.status(500).json({

            success: false,
            message: err.message

        });

    }

}

// ======================================================
// DEFINIR IMAGEM PRINCIPAL
// ======================================================

async function setMainImage(req, res) {

    try {

        await ProductImageService.setMainImage(

            req.params.productId,
            req.params.imageId

        );

        return res.status(200).json({

            success: true,
            message: "Imagem principal atualizada."

        });

    }

    catch (err) {

        console.error(err);

        return res.status(500).json({

            success: false,
            message: err.message

        });

    }

}

// ======================================================
// REMOVER
// ======================================================


async function updateSelection(req, res) {
    try {
        const result = await ProductImageService.updateSelection(
            req.params.productId,
            req.body?.selected_image_ids,
            req.body?.main_image_id
        );
        return res.status(200).json({
            success: true,
            message: "Seleção e ordem das imagens atualizadas.",
            data: result
        });
    } catch (err) {
        console.error(err);
        return res.status(err.status || 400).json({
            success: false,
            message: err.message
        });
    }
}

async function remove(req, res) {

    try {

        await ProductImageService.remove(req.params.id);

        return res.status(200).json({

            success: true,
            message: "Imagem removida."

        });

    }

    catch (err) {

        console.error(err);

        return res.status(500).json({

            success: false,
            message: err.message

        });

    }

}

// ======================================================

module.exports = {

    create,
    getByProductId,
    getMainImage,
    setMainImage,
    updateSelection,
    remove

};