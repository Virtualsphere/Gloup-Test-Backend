import { Sequelize } from "sequelize";
import { connection } from "../database/connection.js";

/**
 * Per-user `isFavorite` for salon lists.
 *
 * The list queries are cached and shared by every user near the same spot, so
 * they must not contain anything personal (they used to, and user B was served
 * user A's hearts for two minutes). The cached rows carry `isFavorite: 0` and
 * this overlays the caller's real favourites with ONE query on the ids on the
 * current page.
 *
 * Never mutates the input (it may be a cached object); returns new rows.
 */
export async function overlayFavourites(rows, userId, { idKey = "id", flagKey = "isFavorite" } = {}) {
    if (!Array.isArray(rows) || rows.length === 0) return rows || [];

    let favourites = new Set();
    if (userId) {
        const ids = [...new Set(rows.map((r) => r[idKey]).filter((id) => id !== null && id !== undefined))];
        if (ids.length) {
            const found = await connection.query(
                "SELECT `store_id` FROM `Favourites` WHERE `user_id` = :userId AND `status` = 'active' AND `store_id` IN (:ids)",
                { replacements: { userId, ids }, type: Sequelize.QueryTypes.SELECT }
            );
            favourites = new Set(found.map((f) => String(f.store_id)));
        }
    }

    return rows.map((row) => ({ ...row, [flagKey]: favourites.has(String(row[idKey])) ? 1 : 0 }));
}
