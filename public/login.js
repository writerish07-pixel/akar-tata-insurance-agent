import { $, post } from "./ui.js";

const form = $("form");
const problem = $(".error");

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("button", form);
  button.disabled = true;
  problem.hidden = true;
  try {
    await post("/api/login", { userId: form.userId.value.trim(), password: form.password.value });
    location.href = "/";
  } catch (error) {
    problem.textContent = error.message;
    problem.hidden = false;
    button.disabled = false;
  }
});

// Already signed in: go straight to the desk.
fetch("/api/me", { credentials: "same-origin" }).then((response) => response.ok && location.replace("/"));
