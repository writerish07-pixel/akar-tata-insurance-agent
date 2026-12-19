const form = document.getElementById("login-form");
const statusEl = document.getElementById("login-status");

async function api(path, options = {}) {
  const response = await fetch(path, { credentials: "same-origin", ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Request failed");
  return data;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  statusEl.textContent = "Signing in…";
  try {
    const data = await api("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userId: form.userId.value.trim(),
        password: form.password.value,
        token: form.token.value.trim(),
      }),
    });
    sessionStorage.setItem("sd_token", data.token);
    location.href = "/";
  } catch (error) {
    statusEl.textContent = error.message;
  }
});

api("/api/me")
  .then(() => {
    location.href = "/";
  })
  .catch(() => {});
