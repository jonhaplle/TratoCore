const { v2: cloudinary } = require("cloudinary");
const fs = require("fs");

function configured() {
    return Boolean(
        process.env.CLOUDINARY_CLOUD_NAME &&
        process.env.CLOUDINARY_API_KEY &&
        process.env.CLOUDINARY_API_SECRET
    );
}

function ensureConfigured() {
    if (!configured()) {
        const error = new Error("Cloudinary não está configurado para armazenamento permanente de imagens.");
        error.status = 503;
        error.code = "CLOUDINARY_NOT_CONFIGURED";
        throw error;
    }
    cloudinary.config({
        cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
        api_key: process.env.CLOUDINARY_API_KEY,
        api_secret: process.env.CLOUDINARY_API_SECRET,
        secure: true
    });
}

function uploadBuffer(buffer, options = {}) {
    ensureConfigured();
    return new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream({
            folder: options.folder || "tratocore/products",
            resource_type: "image",
            public_id: options.public_id,
            overwrite: false,
            unique_filename: false,
            use_filename: false,
            transformation: options.transformation
        }, (error, result) => {
            if (error) return reject(error);
            resolve({
                public_id: result.public_id,
                secure_url: result.secure_url,
                format: result.format,
                bytes: result.bytes,
                width: result.width,
                height: result.height
            });
        });
        stream.end(buffer);
    });
}

async function uploadFile(filePath, options = {}) {
    ensureConfigured();
    const result = await cloudinary.uploader.upload(filePath, {
        folder: options.folder || "tratocore/products",
        resource_type: "image",
        overwrite: false,
        unique_filename: true,
        use_filename: false
    });
    return {
        public_id: result.public_id,
        secure_url: result.secure_url,
        format: result.format,
        bytes: result.bytes,
        width: result.width,
        height: result.height
    };
}

async function destroy(publicId) {
    if (!publicId || !configured()) return;
    ensureConfigured();
    await cloudinary.uploader.destroy(publicId, { resource_type: "image", invalidate: true });
}

module.exports = { configured, uploadBuffer, uploadFile, destroy };
