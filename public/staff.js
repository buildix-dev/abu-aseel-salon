const $ = (id) => document.getElementById(id);
let busy = false,
  previous = "";
function signedIn(ok) {
  $("login").hidden = ok;
  $("board").hidden = !ok;
  if (!ok) {
    if (location.search) history.replaceState(null, "", location.pathname);
    $("back-to-admin").hidden = true;
    $("list").replaceChildren();
    previous = "";
  }
}
function render(data) {
  if (data.isAdmin && new URLSearchParams(location.search).get("view") !== "queue") {
    location.replace("/admin.html");
    return;
  }
  $("back-to-admin").hidden = !data.isAdmin;
  signedIn(true);
  watchBreaks([data]);
  const paused = data.break_until > Date.now();
  if (previous === JSON.stringify([data, paused])) return;
  previous = JSON.stringify([data, paused]);
  $("welcome").textContent = "أهلاً يا " + data.name;
  $("toggle").textContent = data.open ? "إيقاف استقبال حجوزات جديدة" : "فتح الحجز";
  $("toggle").onclick = () => act(data.open ? "pause" : "open");
  $("break-status").textContent = paused
    ? "استراحة حتى " +
      new Date(data.break_until).toLocaleTimeString("ar-EG", {
        hour: "numeric",
        minute: "2-digit",
        timeZone: "Africa/Cairo",
      })
    : "";
  $("break-toggle").textContent = paused ? "إنهاء الاستراحة" : "استراحة 15 دقيقة";
  $("break-toggle").onclick = () => act(paused ? "return" : "break", null, 15);
  const services = $("walk-service");
  const selected = services.value;
  services.replaceChildren(new Option("اختار الخدمة", ""));
  for (const service of data.services.filter((s) => s.active))
    services.add(new Option(service.name, service.id));
  services.value = selected;
  $("walk-form").querySelector("button").disabled = !data.open || paused;
  $("walk-in").hidden = !data.open || paused;
  const list = $("list");
  list.replaceChildren();
  const heading = (text) => {
    const h = document.createElement("h3");
    h.textContent = text;
    list.append(h);
  };
  if (!data.rows.length) heading("مفيش حجوزات حاليًا");
  data.rows.forEach(({ id, name, phone, started, service_id, status }, index) => {
    if (!index) heading(started ? "على الكرسي" : "الدور الحالي");
    if (index === 1) heading("في الانتظار (" + (data.rows.length - 1) + ")");
    const row = document.createElement("div");
    row.className = "row";
    row.innerHTML = '<div><b></b><a dir="ltr"></a></div>';
    row.querySelector("b").textContent = "#" + id + " • " + name;
    const link = row.querySelector("a");
    if (phone) {
      link.href = "tel:" + phone;
      link.textContent = phone;
    } else link.remove();
    const service = data.services.find((s) => s.id === service_id);
    const description = document.createElement("div");
    description.textContent = service
      ? service.name + (service.price_egp == null ? "" : " · " + service.price_egp + " جنيه")
      : "";
    const arrival = document.createElement("span");
    arrival.className = status === "arrived" ? "present" : "";
    arrival.textContent = started ? "" : status === "arrived" ? "✓ وصل" : "لم يؤكد الوصول";
    row.firstChild.append(description, arrival);
    if (!index) {
      const actions = document.createElement("div");
      actions.className = "actions";
      const add = (label, action, primary) => {
        const btn = document.createElement("button");
        btn.textContent = label;
        btn.disabled = paused;
        if (primary) btn.className = "gold";
        btn.onclick = () => {
          if (action !== "absent" || confirm("تخطي " + name + " لعدم الحضور؟")) act(action, id);
        };
        actions.append(btn);
      };
      if (started) add("خلصت ✓", "done", true);
      else {
        add("ابدأ الحلاقة", "start", true);
        add("محضرش", "absent");
      }
      row.append(actions);
    }
    list.append(row);
  });
}
const act = (action, id, minutes) => request("me/action", { action, id, minutes });
let seq = 0;
async function request(route = "me", body) {
  if (busy) {
    if (!body) pending = true;
    return;
  }
  const n = ++seq;
  if (body) busy = true;
  try {
    const res = await fetch(
      "/api/" + route,
      body
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : {},
    );
    const data = await res.json();
    if (n !== seq) return;
    if (res.status === 401) signedIn(false);
    if (!res.ok) {
      if (route !== "me") $("error").textContent = data.error;
      return;
    }
    $("error").textContent = "";
    if (route === "login") {
      $("login").reset();
      busy = false;
      return request();
    }
    if (route === "me/logout") return signedIn(false);
    if (route === "me/walk-in") {
      $("walk-form").reset();
      $("walk-in").open = false;
    }
    render(data);
  } catch {
    $("error").textContent = "الاتصال اتقطع، راجع حالة الدور لما النت يرجع.";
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
$("login").onsubmit = (e) => {
  e.preventDefault();
  request("login", Object.fromEntries(new FormData(e.target)));
};
$("logout").onclick = () => request("me/logout", {});
$("walk-form").onsubmit = (event) => {
  event.preventDefault();
  request("me/walk-in", Object.fromEntries(new FormData(event.currentTarget)));
};
let pending = false;
const watchBreaks = followQueue(() => request());
