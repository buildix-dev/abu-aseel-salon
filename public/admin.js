const $ = (id) => document.getElementById(id);
let busy = false;
function signedIn(ok) {
  $("login-panel").hidden = ok;
  $("dashboard").hidden = !ok;
  $("logout").hidden = !ok;
}
function button(text, action, user, className = "") {
  const el = document.createElement("button");
  el.type = "button";
  el.textContent = text;
  if (className) el.className = className;
  el.addEventListener("click", () => staffAction(user, action));
  return el;
}
function render(data) {
  signedIn(true);
  $("dashboard-error").textContent = "";
  const barbers = data.barbers;
  watchBreaks(barbers);
  const today = barbers.reduce((sum, b) => sum + b.todayDone, 0);
  const month = barbers.reduce((sum, b) => sum + b.monthDone, 0);
  const waiting = barbers.reduce((sum, b) => sum + b.count, 0);
  $("summary").replaceChildren(
    ...[
      ["أدوار نشطة", waiting],
      ["تمت اليوم", today],
      ["تمت هذا الشهر", month],
    ].map(([label, value]) => {
      const card = document.createElement("div");
      card.className = "stat-card";
      const name = document.createElement("span");
      name.textContent = label;
      const count = document.createElement("strong");
      count.textContent = value;
      card.append(name, count);
      return card;
    }),
  );
  const cards = barbers.map((b) => {
    const card = document.createElement("article");
    card.className = "barber-card";
    const head = document.createElement("div");
    head.className = "barber-card-head";
    const image = new Image();
    image.src = b.image;
    image.alt = "";
    const info = document.createElement("div");
    const name = document.createElement("h3");
    name.textContent = b.name;
    const username = document.createElement("small");
    username.dir = "ltr";
    username.textContent = "@" + b.user;
    info.append(name, username);
    const status = document.createElement("span");
    const onBreak = b.break_until && b.break_until > Date.now();
    status.className = "status-pill" + (!b.enabled || !b.open ? " off" : onBreak ? " break" : "");
    status.textContent = !b.enabled
      ? "الحساب معطّل"
      : onBreak
        ? "استراحة حتى " +
          new Date(b.break_until).toLocaleTimeString("ar-EG", {
            hour: "numeric",
            minute: "2-digit",
            timeZone: "Africa/Cairo",
          })
        : b.open
          ? "يستقبل حجوزات"
          : "الحجز متوقف";
    head.append(image, info, status);
    const stats = document.createElement("div");
    stats.className = "barber-stats";
    for (const [label, value] of [
      ["في الدور", b.count],
      ["اليوم", b.todayDone],
      ["هذا الشهر", b.monthDone],
    ]) {
      const block = document.createElement("div");
      const number = document.createElement("strong");
      number.textContent = value;
      const caption = document.createElement("span");
      caption.textContent = label;
      block.append(number, caption);
      stats.append(block);
    }
    const queueTitle = document.createElement("div");
    queueTitle.className = "queue-title";
    queueTitle.textContent = "الطابور الحالي";
    const items = document.createElement("div");
    items.className = "queue-items";
    if (!b.rows.length) {
      const empty = document.createElement("div");
      empty.className = "empty-queue";
      empty.textContent = "مفيش حجوزات حالية";
      items.append(empty);
    }
    for (const [i, ticket] of b.rows.entries()) {
      const row = document.createElement("div");
      row.className = "queue-item";
      const customer = document.createElement("span");
      customer.textContent = `#${ticket.id} · ${ticket.name}${i === 0 && ticket.started ? " (على الكرسي)" : ""}`;
      const service = data.services.find((s) => s.id === ticket.service_id);
      if (service) customer.textContent += " · " + service.name;
      if (!ticket.started && ticket.status === "arrived") customer.textContent += " · وصل";
      const phone = document.createElement("span");
      phone.dir = "ltr";
      phone.textContent = ticket.phone || "داخل الصالون";
      row.append(customer, phone);
      items.append(row);
    }
    const actions = document.createElement("div");
    actions.className = "admin-actions";
    if (b.user !== "aseel")
      actions.append(
        button(
          b.enabled ? "تعطيل الحساب" : "تفعيل الحساب",
          b.enabled ? "disable" : "enable",
          b.user,
          b.enabled ? "danger" : "",
        ),
      );
    actions.append(
      button(b.open ? "إيقاف الحجز" : "فتح الحجز", b.open ? "pause" : "open", b.user),
      button("إعادة كلمة السر", "reset-password", b.user),
      button(onBreak ? "إنهاء الاستراحة" : "استراحة 15 دقيقة", onBreak ? "return" : "break", b.user),
    );
    card.append(head, stats, queueTitle, items, actions);
    return card;
  });
  $("barbers").replaceChildren(...cards);
  const drafts = new Map(
    [...document.querySelectorAll(".service-edit[data-dirty]")].map((form) => [
      form.elements.id.value,
      Object.fromEntries(new FormData(form)),
    ]),
  );
  if (!document.activeElement.closest(".service-edit") || !drafts.size) {
    $("services").replaceChildren(
      ...(data.services.length
        ? data.services.map((service) => {
            const item = document.createElement("div");
            item.className = "service-item";
            const name = document.createElement("strong");
            name.textContent = service.name;
            const form = document.createElement("form");
            form.className = "service-edit";
            form.innerHTML =
              '<input name="id" type="hidden"><label>المدة بالدقائق<input name="minutes" type="number" min="1" max="240" required></label><label>السعر بالجنيه<input name="price_egp" type="number" min="0" step="1" placeholder="لم يحدد"></label><button type="submit">حفظ</button>';
            form.elements.id.value = service.id;
            form.elements.minutes.value = service.minutes;
            form.elements.price_egp.value = service.price_egp ?? "";
            const draft = drafts.get(service.id);
            if (draft) {
              form.elements.minutes.value = draft.minutes;
              form.elements.price_egp.value = draft.price_egp;
              form.dataset.dirty = "true";
            }
            item.append(name, form);
            return item;
          })
        : [
            Object.assign(document.createElement("p"), {
              textContent: "شغّل ترحيل الخدمات في Supabase لعرض الخدمات.",
            }),
          ]),
    );
  }
  $("updated").textContent =
    "آخر تحديث " +
    new Date().toLocaleTimeString("ar-EG", { hour: "numeric", minute: "2-digit", timeZone: "Africa/Cairo" });
}
async function request(route = "admin/overview", body) {
  if (busy) {
    if (!body) pending = true;
    return;
  }
  const n = ++seq;
  busy = !!body;
  try {
    const response = await fetch(
      "/api/" + route,
      body
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : {},
    );
    const data = await response.json();
    if (n !== seq) return;
    if (response.status === 401) {
      signedIn(false);
      return;
    }
    if (!response.ok) {
      const message = data.error || "تعذر تنفيذ الطلب";
      if (route === "login") $("login-error").textContent = message;
      else if (response.status === 403) {
        signedIn(false);
        $("login-error").textContent = message;
      } else $("dashboard-error").textContent = message;
      return;
    }
    if (route === "login") {
      $("login").reset();
      $("login-error").textContent = "";
      busy = false;
      return request();
    }
    if (route === "me/logout") {
      signedIn(false);
      return;
    }
    if (route === "admin/staff" && data.temporaryPassword) {
      $("new-password").textContent = data.temporaryPassword;
      $("password-dialog").showModal();
    }
    if (route === "admin/services") {
      for (const form of document.querySelectorAll(".service-edit"))
        if (form.elements.id.value === body.id) delete form.dataset.dirty;
    }
    render(data.barbers ? data : await getOverview());
  } catch {
    $("dashboard-error").textContent = "تعذر الاتصال، حاول التحديث.";
  } finally {
    if (n === seq) {
      busy = false;
      if (pending) {
        pending = false;
        request();
      }
    }
  }
}
async function getOverview() {
  const response = await fetch("/api/admin/overview");
  if (!response.ok) throw Error("overview");
  return response.json();
}
async function staffAction(user, action) {
  const prompt = {
    disable: "تعطّل حساب الحلاق؟",
    ["reset-password"]: "تغيّر كلمة سر الحلاق؟",
  }[action];
  if (prompt && !confirm(prompt)) return;
  await request("admin/staff", { user, action });
}
$("services").addEventListener("submit", async (event) => {
  if (!event.target.matches(".service-edit")) return;
  event.preventDefault();
  const values = Object.fromEntries(new FormData(event.target));
  values.minutes = Number(values.minutes);
  values.price_egp = values.price_egp === "" ? null : Number(values.price_egp);
  await request("admin/services", values);
});
$("login").addEventListener("submit", (event) => {
  event.preventDefault();
  request("login", Object.fromEntries(new FormData(event.currentTarget)));
});
$("logout").addEventListener("click", () => request("me/logout", {}));
$("refresh").addEventListener("click", () => request());
$("close-dialog").addEventListener("click", () => $("password-dialog").close());
$("copy-password").addEventListener("click", async () => {
  await navigator.clipboard.writeText($("new-password").textContent);
  $("copy-password").textContent = "اتنسخت";
});
$("services").addEventListener("input", (event) => {
  event.target.form.dataset.dirty = "true";
});
let seq = 0,
  pending = false;
const watchBreaks = followQueue(() => request());
