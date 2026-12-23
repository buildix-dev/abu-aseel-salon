const $ = (id) => document.getElementById(id);
let busy = false,
  previous = "";
function signedIn(ok) {
  $("login").hidden = ok;
  $("board").hidden = !ok;
  if (!ok) {
    $("list").replaceChildren();
    previous = "";
  }
}
function render(data) {
  signedIn(true);
  if (previous === JSON.stringify(data)) return;
  previous = JSON.stringify(data);
  $("welcome").textContent = "أهلاً يا " + data.name;
  $("toggle").textContent = data.open
    ? "إيقاف استقبال حجوزات جديدة"
    : "فتح الحجز";
  $("toggle").onclick = () => act(data.open ? "pause" : "open");
  const onBreak = data.break_until && data.break_until > Date.now();
  $("break-status").textContent = onBreak
    ? "استراحة حتى " + new Date(data.break_until).toLocaleTimeString("ar-EG", { hour: "numeric", minute: "2-digit", timeZone: "Africa/Cairo" })
    : "";
  $("break-toggle").textContent = onBreak ? "إنهاء الاستراحة" : "استراحة 15 دقيقة";
  $("break-toggle").onclick = () => act(onBreak ? "return" : "break", null, 15);
  const list = $("list");
  list.replaceChildren();
  const heading = (text) => {
    const h = document.createElement("h3");
    h.textContent = text;
    list.append(h);
  };
  if (!data.rows.length) heading("مفيش حجوزات حاليًا");
  data.rows.forEach(({ id, name, phone, started }, index) => {
    if (!index) heading(started ? "على الكرسي" : "الدور الحالي");
    if (index === 1) heading("في الانتظار (" + (data.rows.length - 1) + ")");
    const row = document.createElement("div");
    row.className = "row";
    row.innerHTML = '<div><b></b><a dir="ltr"></a></div>';
    row.querySelector("b").textContent = "#" + id + " • " + name;
    const link = row.querySelector("a");
    link.href = "tel:" + phone;
    link.textContent = phone;
    if (!index) {
      const actions = document.createElement("div");
      actions.className = "actions";
      const add = (label, action, primary) => {
        const btn = document.createElement("button");
        btn.textContent = label;
        if (primary) btn.className = "gold";
        btn.onclick = () => {
          if (action !== "absent" || confirm("تخطي " + name + " لعدم الحضور؟"))
            act(action, id);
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
  if (busy) return;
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
    render(data);
  } catch {
    $("error").textContent = "الاتصال اتقطع، راجع حالة الدور لما النت يرجع.";
  } finally {
    if (n === seq) busy = false;
  }
}
$("login").onsubmit = (e) => {
  e.preventDefault();
  request("login", Object.fromEntries(new FormData(e.target)));
};
$("logout").onclick = () => request("me/logout", {});
request();
setInterval(() => {
  if (!document.hidden && !$("board").hidden) request();
}, 5000);
