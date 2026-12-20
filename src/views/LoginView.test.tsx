import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vite-plus/test";
import { AuthApiError } from "../data/authClient.ts";
import { LoginView } from "./LoginView.tsx";

describe("LoginView seam", () => {
  it("renders Kcal Ledger heading, Passphrase unlock form, visibility toggle, and disabled Demo Sandbox CTA", async () => {
    const user = userEvent.setup();
    render(
      <LoginView configured={true} onLogin={vi.fn<(passphrase: string) => Promise<void>>()} />,
    );

    expect(screen.getByRole("heading", { name: "Kcal Ledger" })).toBeInTheDocument();

    const input = screen.getByLabelText("Owner passphrase");
    expect(input).toHaveAttribute("type", "password");
    expect(screen.getByRole("button", { name: "Unlock ledger" })).toBeEnabled();

    const toggle = screen.getByRole("button", { name: "Show passphrase" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await user.click(toggle);
    expect(input).toHaveAttribute("type", "text");
    expect(screen.getByRole("button", { name: "Hide passphrase" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    const demoButton = screen.getByRole("button", { name: "Explore Demo Sandbox" });
    expect(demoButton).toBeDisabled();
    expect(screen.getByText(/Demo Sandbox unlocks in Milestone M4/i)).toBeInTheDocument();
  });

  it("shows unconfigured-secrets warning and disables unlock form when configured=false", () => {
    render(
      <LoginView configured={false} onLogin={vi.fn<(passphrase: string) => Promise<void>>()} />,
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("OWNER_PASSPHRASE_HASH");
    expect(alert).toHaveTextContent("SESSION_SECRET");
    expect(screen.getByLabelText("Owner passphrase")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Unlock ledger" })).toBeDisabled();
  });

  it("displays accessible error alerts for invalid passphrase (401) and rate-limit lockout (429)", async () => {
    const user = userEvent.setup();
    const onLogin = vi
      .fn<(passphrase: string) => Promise<void>>()
      .mockRejectedValueOnce(new AuthApiError("Invalid passphrase", 401))
      .mockRejectedValueOnce(
        new AuthApiError("Too many failed attempts. Try again later.", 429, 125),
      )
      .mockRejectedValueOnce(
        new AuthApiError("Too many failed attempts. Try again later.", 429, 1),
      );

    render(<LoginView configured={true} onLogin={onLogin} />);

    const input = screen.getByLabelText("Owner passphrase");
    const submit = screen.getByRole("button", { name: "Unlock ledger" });

    expect(input).not.toHaveAttribute("aria-invalid");
    expect(input).not.toHaveAttribute("aria-describedby");

    await user.type(input, "wrong-passphrase-16chars");
    await user.click(submit);

    const invalidAlert = screen.getByRole("alert");
    expect(invalidAlert).toHaveAttribute("id", "owner-passphrase-error");
    expect(invalidAlert).toHaveTextContent("Invalid passphrase");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-describedby", "owner-passphrase-error");

    await user.click(submit);
    expect(screen.getByRole("alert")).toHaveTextContent(/125 seconds/i);

    await user.click(submit);
    expect(screen.getByRole("alert")).toHaveTextContent(/\b1 second\b/i);
  });

  it("renders sessionNotice as an informational warning without disabling the unlock form", () => {
    render(
      <LoginView
        configured={true}
        sessionNotice="Your Owner session expired. Sign in again to continue."
        onLogin={vi.fn<(passphrase: string) => Promise<void>>()}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent(/Your Owner session expired/i);
    expect(screen.getByLabelText("Owner passphrase")).toBeEnabled();
    expect(screen.getByRole("button", { name: "Unlock ledger" })).toBeEnabled();
  });
});
