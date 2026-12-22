/**
 * Replaces the amenity master list (Aminities) with the seven amenities of the
 * Edit Salon design: AC, WiFi, Dedicated Car Parking, Washroom, Wheelchair
 * Accessibility, Card Machine (UPI / Card), TV.
 *
 * An existing row that already stands for one of them (for example
 * "Air Conditionar" or "Washrom") is renamed rather than deleted, so salons
 * that ticked it keep it. A design amenity with no existing row is added.
 * Every other amenity is deleted together with its salon links
 * (StoreAminities), so the partner and user apps stop showing it.
 *
 * Safe to re-run: a second run finds the design names and changes nothing.
 */

import { tableExists } from "../src/core/database/migrationHelpers.js";

// `match` lists the lower-cased, trimmed names that count as this amenity.
// `icon` is the Iconify name the apps draw.
const AMENITIES = [
  { name: "AC", icon: "iconoir:air-conditioner", match: ["ac", "air conditionar", "air conditioner", "air conditioning"] },
  { name: "WiFi", icon: "mdi:wifi", match: ["wifi", "wi-fi", "wi fi"] },
  { name: "Dedicated Car Parking", icon: "mynaui:parking", match: ["dedicated car parking", "car parking", "parking"] },
  { name: "Washroom", icon: "marketeq:toilet", match: ["washroom", "washrom", "toilet", "restroom"] },
  { name: "Wheelchair Accessibility", icon: "mdi:wheelchair-accessibility", match: ["wheelchair accessibility", "wheelchair access", "wheelchair"] },
  { name: "Card Machine (UPI / Card)", icon: "streamline-cyber:credit-card-payment-machine", match: ["card machine (upi / card)", "card machine"] },
  { name: "TV", icon: "mdi:television", match: ["tv", "television"] },
];

export async function up({ context: queryInterface }) {
  if (!(await tableExists(queryInterface, "Aminities"))) {
    console.log("[migrate] skip: Aminities table does not exist");
    return;
  }
  const { sequelize } = queryInterface;
  const hasLinks = await tableExists(queryInterface, "StoreAminities");

  await sequelize.transaction(async (transaction) => {
    const [rows] = await sequelize.query("SELECT id, name FROM `Aminities` ORDER BY id", { transaction });
    const keep = [];

    for (const amenity of AMENITIES) {
      // Earliest matching row not already taken by another design amenity.
      const hit = rows.find(
        (r) => !keep.includes(r.id) && amenity.match.includes(String(r.name ?? "").trim().toLowerCase())
      );
      if (hit) {
        await sequelize.query("UPDATE `Aminities` SET name = :name, icon = :icon WHERE id = :id", {
          replacements: { name: amenity.name, icon: amenity.icon, id: hit.id },
          transaction,
        });
        keep.push(hit.id);
      } else {
        const [id] = await sequelize.query("INSERT INTO `Aminities` (name, icon) VALUES (:name, :icon)", {
          replacements: { name: amenity.name, icon: amenity.icon },
          transaction,
        });
        keep.push(id);
      }
    }

    if (hasLinks) {
      const [links] = await sequelize.query(
        "DELETE FROM `StoreAminities` WHERE aminities_id IS NULL OR aminities_id NOT IN (:keep)",
        { replacements: { keep }, transaction }
      );
      console.log(`[migrate] removed ${links?.affectedRows ?? "?"} salon link(s) to old amenities`);
    }
    const [removed] = await sequelize.query("DELETE FROM `Aminities` WHERE id NOT IN (:keep)", {
      replacements: { keep },
      transaction,
    });
    console.log(`[migrate] amenity list set to the design's 7; removed ${removed?.affectedRows ?? "?"} old amenity(s)`);
  });
}

// Deleted amenities and their salon links can't be brought back.
export async function down() {}
