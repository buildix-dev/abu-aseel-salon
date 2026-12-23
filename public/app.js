const $ = (id) => document.getElementById(id);
const menu = $("menu"),
  nav = document.querySelector("nav"),
  form = $("reserve"),
  choice = $("choice"),
  serviceChoice = $("service-choice");
menu.onclick = () => menu.setAttribute("aria-expanded", nav.classList.toggle("show"));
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
  version = 0,
  serviceVersion = "";
let receivedAt = 0,
  busy = false;
const clock = new Intl.DateTimeFormat("ar-EG", {
  hour: "numeric",
  minute: "2-digit",
  timeZone: "Africa/Cairo",
});
function timing(row, elapsed = Math.max(0, performance.now() - receivedAt)) {
  const pause = Math.max(0, row.pause - elapsed);
  const left = row.eta - current.now - row.pause + pause - Math.min(row.countdown, elapsed);
  return { pause, left, wait: Math.ceil(left / 60000), time: clock.format(current.now + elapsed + left) };
}
function describe(service) {
  return (
    service.minutes +
    " دقيقة · " +
    (service.price_egp == null ? "السعر في الصالون" : service.price_egp + " جنيه")
  );
}
function preview() {
  if (!current) return;
  const auto = choice.value === "fastest";
  const barber = current.barbers.find((b) => b.open && b.user === (auto ? current.fastest : choice.value));
  $("confirm-booking").disabled = busy || !barber;
  $("preview").hidden = !barber;
  if (!barber) return;
  const { wait, time } = timing(barber);
  if ($("pick-image").getAttribute("src") !== barber.image) $("pick-image").src = barber.image;
  $("pick-name").textContent = (auto ? "أقل انتظار مع " : "") + barber.name;
  $("pick-time").textContent = wait
    ? "قدامك " + barber.count + " · حوالي " + wait + " دقيقة · " + time
    : "مفيش حد قبلك، تقدر تيجي دلوقتي";
  const service = current.services.find((s) => s.id === serviceChoice.value);
  $("pick-service").textContent = service ? "مدة الخدمة " + describe(service) : "";
}
choice.onchange = serviceChoice.onchange = preview;
$("route").href = document.querySelector(".directions").href;
function updateTimes() {
  if (!current || document.hidden) return;
  current.barbers.forEach((b, i) => {
    const label = $("people").children[i].querySelector("strong");
    const text = !b.open
      ? b.pause
        ? "استراحة حتى " + clock.format(b.break_until)
        : "غير متاح"
      : b.count
        ? b.count + " في الدور • " + timing(b).wait + " د"
        : "متاح دلوقتي";
    if (label.textContent !== text) label.textContent = text;
  });
  const t = current.booking;
  if (t?.status !== "active") {
    const elapsed = Math.max(0, performance.now() - receivedAt);
    current.fastest =
      current.barbers
        .filter((b) => b.open)
        .sort((a, b) => timing(a, elapsed).left - timing(b, elapsed).left || a.count - b.count)[0]?.user ??
      null;
    return preview();
  }
  const { pause, wait, time } = timing(t);
  const status = t.started
    ? "الحلاقة بدأت"
    : pause
      ? "الحلاق في استراحة"
      : !t.count
        ? "دورك دلوقتي، اتفضل عند الحلاق"
        : (wait <= 15 ? "دورك قرب · " : "") + "قدامك " + t.count + " في الدور";
  if ($("ticket-status").textContent !== status) $("ticket-status").textContent = status;
  $("ticket-time").textContent = !t.started && wait ? "حوالي " + wait + " دقيقة · دورك المتوقع " + time : "";
}
setInterval(updateTimes, 10000);

function notifications(t) {
  const button = $("notify");
  const supported = typeof Notification !== "undefined";
  const enabled =
    supported &&
    Notification.permission === "granted" &&
    localStorage.getItem("salon-notifications") === "on";
  button.hidden = !!t.started || (!t.count && !t.pause) || !supported;
  button.textContent = enabled ? "التنبيه مفعّل والصفحة مفتوحة · إيقاف" : "فعّل تنبيه قرب دورك";
  if (!enabled || t.started || t.pause || t.count > 2) return;
  const key = "near-turn-" + t.id + (t.count ? "-soon" : "-now");
  if (localStorage.getItem(key)) return;
  try {
    new Notification("صالون أبو أسيل", {
      body: t.count ? `باقي ${t.count} قبلك مع ${t.barber}.` : `دورك دلوقتي مع ${t.barber}.`,
      icon: "/icon.svg",
    });
    localStorage.setItem(key, "sent");
  } catch {
    $("error").textContent = "الإشعارات مش متاحة هنا، تابع دورك من الصفحة.";
  }
}
function render(data) {
  const firstLoad = !current;
  const { barbers, booking: t } = data;
  const services = data.services || [];
  const nextServiceVersion = JSON.stringify(services);
  if (nextServiceVersion !== serviceVersion) {
    serviceVersion = nextServiceVersion;
    const selected = serviceChoice.value;
    serviceChoice.replaceChildren(new Option("اختار الخدمة", ""));
    const cards = [];
    for (const service of services) {
      serviceChoice.add(new Option(`${service.name} · ${service.minutes} دقيقة`, service.id));
      const card = document.createElement("article");
      const icon = document.createElement("i");
      icon.dataset.lucide =
        service.id === "beard" ? "brush" : service.id === "styling" ? "sparkles" : "scissors";
      const heading = document.createElement("h3");
      heading.textContent = service.name;
      const detail = document.createElement("p");
      detail.className = "service-detail";
      detail.textContent = `${service.minutes} دقيقة · ${service.price_egp == null ? "السعر يُحدد في الصالون" : `${service.price_egp} جنيه`}`;
      card.append(icon, heading, detail);
      const choose = document.createElement("button");
      choose.className = "choose-service";
      choose.textContent = "اختار الخدمة ←";
      choose.onclick = () => {
        if (current.booking?.status !== "active") serviceChoice.value = service.id;
        preview();
        location.hash = "book";
      };
      card.append(choose);
      cards.push(card);
    }
    if (services.some((s) => s.id === selected)) serviceChoice.value = selected;
    $("service-cards").replaceChildren(...cards);
    lucide.createIcons();
  }
  const open = barbers.filter((b) => b.open);
  const active = t?.status === "active";
  const profiles = list => JSON.stringify(list?.map(b=>[b.user,b.name,b.image,b.phone,b.role]));
  if (profiles(current?.barbers) !== profiles(barbers)) {
    const selected = choice.value;
    $("people").replaceChildren();
    choice.options.length = 1;
    for (const b of barbers) {
      const card = document.createElement("button");
      card.className = "person";
      card.innerHTML = '<img alt=""><span><b></b><strong></strong></span><i data-lucide="arrow-up-left"></i>';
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
    choice.value = selected;
    if (selected && !choice.value) $("error").textContent = "الحلاق مش متاح، اختار حلاق تاني.";
    lucide.createIcons();
  }
  current = data;
  receivedAt = performance.now();
  watchBreaks(barbers, data.now);
  document.querySelectorAll(".choose-service").forEach((btn) => {
    btn.hidden = active;
  });
  $("faces").replaceChildren(
    ...open.slice(0, 4).map((b) => {
      const img = new Image();
      img.alt = "";
      img.src = b.image;
      return img;
    }),
  );
  $("available").textContent = open.length
    ? open.length + " " + (open.length === 1 ? "حلاق متاح" : "حلاقين متاحين") + " دلوقتي"
    : "الحجز متوقف مؤقتًا";
  $("available").classList.toggle("closed", !open.length);
  barbers.forEach((b, i) => {
    const card = $("people").children[i].querySelector(".person");
    card.disabled = !b.open;
    choice.options[i + 1].disabled = !b.open;
    choice.options[i + 1].textContent = b.name + (b.open ? "" : " (غير متاح)");
    if (!b.open && choice.value === b.user) {
      choice.selectedIndex = -1;
      $("error").textContent = "الحلاق اللي اخترته مش متاح، اختار حلاق تاني.";
    }
  });
  form.hidden = active;
  $("ticket").hidden = !active;
  $("cta").textContent = $("title").textContent = active ? "تابع دورك" : "احجز دورك";
  $("notice").textContent =
    {
      cancelled: "تم إلغاء حجزك.",
      done: "نعيماً! دورك خلص.",
      absent: "فاتك دورك، تقدر تحجز من جديد.",
    }[t?.status] || "";
  $("hint").textContent = active
    ? "تابع دورك من نفس المتصفح. الوقت تقديري وبيتحدّث تلقائيًا."
    : !open.length
      ? "الحجز متوقف مؤقتًا، جرّب تاني لما يفتح حلاق."
      : "اختار حلاقك أو سيبنا نرشّح لك أقل وقت انتظار. الوقت تقديري وبيتحدّث مع حركة الدور.";
  if (active) {
    const barber = barbers.find((b) => b.user === t.user);
    $("ticket-image").src = barber.image;
    $("barber-name").textContent = t.barber;
    $("ticket-number").textContent = "#" + t.id;
    const service = services.find((s) => s.id === t.service_id);
    $("ticket-service").textContent = [t.service, service && describe(service)].filter(Boolean).join(" · ");
    $("arrival-state").textContent = t.arrived && !t.started ? "✓ أكدت وصولك للصالون" : "";
    $("arrive").hidden = $("route").hidden = t.arrived;
    $("cancel").hidden = !!t.started;
    notifications(t);
  }
  updateTimes();
  if (firstLoad && location.hash === "#book") $("book").scrollIntoView({ behavior: "instant" });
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
        : { headers: watchBreaks.version ? { "X-Queue-Version": watchBreaks.version } : {} },
    );
    const data = await res.json();
    if (seq !== version) return;
    if (!res.ok) {
      if (body) $("error").textContent = data.error;
      else $("offline").hidden = false;
      if (body) refreshPending = true;
      else retry();
      return;
    }
    $("offline").hidden = true;
    if (body) {
      watchBreaks.version = null;
      form.reset();
      $("error").textContent = "";
    }
    clearTimeout(retryTimer);
    render(data);
    if (body) $("book").scrollIntoView();
  } catch (e) {
    $("offline").hidden = false;
    console.error(e);
    retry();
  }
}
let refreshPending = false,
  retryTimer;
function retry() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(refresh, 10000);
}
function refresh() {
  if (busy) refreshPending = true;
  else if (!document.hidden) request();
}
async function submit(route, body, btn) {
  if (busy) return;
  busy = btn.disabled = true;
  await request(route, body);
  busy = btn.disabled = false;
  preview();
  if (refreshPending) {
    refreshPending = false;
    refresh();
  }
}
form.onsubmit = (e) => {
  e.preventDefault();
  submit(
    "book",
    { ...Object.fromEntries(new FormData(form)), suggested: current.fastest },
    form.querySelector("button"),
  );
};
$("notify").onclick = async () => {
  if (localStorage.getItem("salon-notifications") === "on" && Notification.permission === "granted") {
    localStorage.removeItem("salon-notifications");
  } else if ((await Notification.requestPermission()) === "granted") {
    localStorage.setItem("salon-notifications", "on");
    $("error").textContent = "";
  } else {
    $("error").textContent = "فعّل الإشعارات من إعدادات المتصفح عشان يوصلك التنبيه.";
  }
  if (current.booking?.status === "active") notifications(current.booking);
};
$("arrive").onclick = () => submit("arrive", { id: current.booking.id }, $("arrive"));
$("cancel").onclick = () => {
  if (confirm("متأكد إنك عايز تلغي دورك؟")) submit("cancel", { id: current.booking.id }, $("cancel"));
};
const watchBreaks = followQueue(refresh);
