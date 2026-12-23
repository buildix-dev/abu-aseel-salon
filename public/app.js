const $ = (id) => document.getElementById(id);
const menu = $("menu"),
  nav = document.querySelector("nav"),
  form = $("reserve"),
  choice = $("choice");
menu.onclick = () =>
  menu.setAttribute("aria-expanded", nav.classList.toggle("show"));
nav.onclick = () => {
  nav.classList.remove("show");
  menu.setAttribute("aria-expanded", "false");
};
lucide.createIcons();
const observer = new IntersectionObserver((entries) =>
  entries.forEach((e) => {
    if (e.isIntersecting) {
      e.target.classList.add("enter");
      observer.unobserve(e.target);
    }
  }),
);
document.querySelectorAll(".block").forEach((el) => observer.observe(el));
let current,
  version = 0;
const eta = (b) =>
  b.wait
    ? "قدامك " +
      b.count +
      " • حوالي " +
      b.wait +
      " دقيقة • الوصول المتوقع " +
      new Date(b.eta).toLocaleTimeString("ar-EG", {
        hour: "numeric",
        minute: "2-digit",
        timeZone: "Africa/Cairo",
      })
    : "مفيش حد قبلك، تقدر تيجي دلوقتي";
function preview() {
  const b = current?.barbers.find((b) => b.user === choice.value);
  $("preview").textContent = b ? eta(b) : "";
}
choice.onchange = preview;
function render(data) {
  const { barbers, booking: t } = data;
  const open = barbers.filter((b) => b.open);
  const active = t?.status === "active";
  if (!current) {
    for (const b of barbers) {
      const card = document.createElement("button");
      card.className = "person";
      card.innerHTML =
        '<img alt=""><span><b></b><strong></strong></span><i data-lucide="arrow-up-left"></i>';
      card.querySelector("img").src = b.image;
      card.querySelector("b").textContent = b.name;
      card.onclick = () => {
        choice.value = b.user;
        preview();
        location.hash = "book";
        $("book").scrollIntoView();
      };
      const profile = document.createElement("div");
      profile.className = "profile";
      profile.append(card);
      if (b.role) {
        const role = document.createElement("span");
        role.className = "role";
        role.textContent = b.role;
        profile.append(role);
      }
      if (b.phone) {
        const call = document.createElement("a");
        call.className = "call";
        call.href = "tel:+20" + b.phone.slice(1);
        call.setAttribute("aria-label", "اتصل بـ " + b.name + " " + b.phone);
        call.innerHTML = '<i data-lucide="phone"></i><bdi dir="ltr"></bdi>';
        call.querySelector("bdi").textContent = b.phone;
        profile.append(call);
      }
      $("people").append(profile);
      choice.add(new Option(b.name, b.user));
    }
    lucide.createIcons();
  }
  current = data;
  $("faces").replaceChildren(
    ...open.slice(0, 4).map((b) => {
      const img = new Image();
      img.alt = "";
      img.src = b.image;
      return img;
    }),
  );
  $("available").textContent = open.length
    ? open.length +
      " " +
      (open.length === 1 ? "حلاق متاح" : "حلاقين متاحين") +
      " دلوقتي"
    : "الحجز متوقف مؤقتًا";
  $("available").classList.toggle("closed", !open.length);
  barbers.forEach((b, i) => {
    const card = $("people").children[i].querySelector(".person");
    card.disabled = !b.open;
    card.querySelector("strong").textContent = !b.open
      ? "غير متاح"
      : b.count
        ? b.count + " في الدور • " + b.wait + " د"
        : "متاح دلوقتي";
    choice.options[i + 1].disabled = !b.open;
    choice.options[i + 1].textContent = b.name + (b.open ? "" : " (غير متاح)");
    if (!b.open && choice.value === b.user) choice.value = "";
  });
  preview();
  form.hidden = active;
  $("ticket").hidden = !active;
  $("cta").textContent = $("title").textContent = active
    ? "تابع دورك"
    : "احجز دورك";
  $("notice").textContent =
    {
      cancelled: "تم إلغاء حجزك.",
      done: "نعيماً! دورك خلص.",
      absent: "فاتك دورك، تقدر تحجز من جديد.",
    }[t?.status] || "";
  if (active) {
    $("details").replaceChildren();
    const h = document.createElement("h3");
    h.textContent = "حجز رقم " + t.id + " مع " + t.barber;
    $("details").append(
      h,
      t.started
        ? "الحلاقة بدأت"
        : t.count
          ? eta(t)
          : "دورك دلوقتي، اتفضل عند الحلاق",
    );
    $("cancel").hidden = !!t.started;
  }
}
async function request(route = "state", body) {
  const seq = ++version;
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
    if (seq !== version) return;
    $("offline").hidden = true;
    if (!res.ok) {
      $("error").textContent = data.error;
      return;
    }
    if (body) {
      form.reset();
      $("error").textContent = "";
    }
    render(data);
  } catch (e) {
    $("offline").hidden = false;
    console.error(e);
  }
}
let busy = false;
async function submit(route, body, btn) {
  if (busy) return;
  busy = btn.disabled = true;
  await request(route, body);
  busy = btn.disabled = false;
}
form.onsubmit = (e) => {
  e.preventDefault();
  submit(
    "book",
    Object.fromEntries(new FormData(form)),
    form.querySelector("button"),
  );
};
$("cancel").onclick = () => {
  if (confirm("متأكد إنك عايز تلغي دورك؟"))
    submit("cancel", { id: current.booking.id }, $("cancel"));
};
request();
setInterval(() => {
  if (!busy && !document.hidden) request();
}, 5000);
document.addEventListener("visibilitychange", () => {
  if (!busy && !document.hidden) request();
});
