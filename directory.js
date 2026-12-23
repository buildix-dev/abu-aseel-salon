const { randomUUID } = require("node:crypto");
const initial = require("./team.json");

module.exports = function directory(db) {
  const bucket = db.storage.from("salon-profiles");
  let cached;
  async function read(fresh = false) {
    if (!fresh && cached && cached.until > Date.now()) return cached;
    const { data, error } = await bucket.list("team", { limit: 1, sortBy: { column: "name", order: "desc" } });
    if (error) throw error;
    const revision = data[0]?.name || "";
    if (revision === cached?.revision) {
      cached.until = Date.now() + 4000;
      return cached;
    }
    let members = initial;
    if (revision) {
      const file = await bucket.download("team/" + revision);
      if (file.error) throw file.error;
      members = JSON.parse(await file.data.text());
    }
    return (cached = { revision, members, until: Date.now() + 4000 });
  }

  async function save(previous, members) {
    // Only one writer can create the next revision, even across Vercel instances.
    const number = previous.revision ? parseInt(previous.revision, 10) + 1 : 1;
    const revision = String(number).padStart(10, "0") + ".json";
    const { error } = await bucket.upload("team/" + revision, Buffer.from(JSON.stringify(members)), {
      contentType: "application/json",
      upsert: false,
      cacheControl: "0",
    });
    if (error) {
      cached = null;
      throw error;
    }
    cached = { revision, members, until: Date.now() + 4000 };
    if (previous.revision) await bucket.remove(["team/" + previous.revision]).catch(() => {});
  }

  async function photo(value) {
    if (!/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(value)) return null;
    const bytes = Buffer.from(value.split(",")[1], "base64");
    if (bytes.length > 250000 || bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255) return null;
    const name = randomUUID() + ".jpg";
    const { error } = await bucket.upload("photos/" + name, bytes, { contentType: "image/jpeg" });
    if (error) throw error;
    return "/api/photo/" + name;
  }
  async function removePhoto(url) {
    if (url?.startsWith("/api/photo/")) await bucket.remove(["photos/" + url.split("/").pop()]).catch(() => {});
  }
  return { read, save, photo, removePhoto, bucket };
};
