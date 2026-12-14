import crypto from "crypto";
import jwt from "jsonwebtoken";
import User from "../models/User.js";

const JWT_SECRET = process.env.JWT_SECRET || "bmarket_jwt_secret_dev_key_2026_secure";

async function resolveUserFromToken(token) {
    const payload = jwt.verify(token, JWT_SECRET);
    let user = null;
    try {
        user = await User.findById(payload.id).select("-password -passwordHash");
    } catch (dbErr) {
        // DB might be offline or user might be in-memory
    }
    if (!user) {
        user = { _id: payload.id, id: payload.id, role: payload.role || "customer" };
    }
    return user;
}

export async function protect(req, res, next) {
    try {
        const h = req.headers.authorization;
        if (!h?.startsWith("Bearer ")) {
            return res.status(401).json({ success: false, message: "Login required" });
        }
        req.user = await resolveUserFromToken(h.slice(7));
        next();
    } catch (e) {
        res.status(401).json({ success: false, message: "Invalid or expired token" });
    }
}

export async function optionalAuth(req, _res, next) {
    try {
        const h = req.headers.authorization;
        if (h?.startsWith("Bearer ")) {
            req.user = await resolveUserFromToken(h.slice(7));
        }
    } catch (_e) {
        req.user = null;
    }
    next();
}

function timingSafeMatch(provided, expected) {
    if (!provided || !expected) return false;
    const a = Buffer.from(String(provided).trim(), "utf8");
    const b = Buffer.from(String(expected).trim(), "utf8");
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

export async function requireAdmin(req, res, next) {
    const adminKey = req.headers["x-rag-admin-key"] || req.headers["x-admin-key"];
    const expectedInternal = process.env.RAG_INTERNAL_TOKEN;

    if (expectedInternal && timingSafeMatch(adminKey, expectedInternal)) {
        req.isInternalAdmin = true;
        return next();
    }

    const h = req.headers.authorization;
    if (!h?.startsWith("Bearer ")) {
        return res.status(401).json({
            success: false,
            message: "Admin authentication required."
        });
    }

    try {
        const user = await resolveUserFromToken(h.slice(7));
        req.user = user;
        if (user && user.role === "admin") {
            return next();
        }
        return res.status(403).json({
            success: false,
            message: "Forbidden: admin privileges required."
        });
    } catch (_e) {
        return res.status(401).json({
            success: false,
            message: "Invalid or expired token."
        });
    }
}
