import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vite-plus/test";
import { AuthApiError } from "../data/authClient.ts";
import { LoginView } from "./LoginView.tsx";

describe("LoginView seam", () => {
  it("renders Kcal Ledger heading, Passphrase unlock form, visibility toggle, and enabled Demo Sandbox CTA", async () => {
    const user = userEvent.setup();
    const onEnterDemo = vi.fn<() => void>();
    render(
      <LoginView
        configured={true}
        onLogin={vi.fn<(passphrase: string) => Promise<void>>()}
        onEnterDemo={onEnterDemo}
      />,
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

    const demoButton = screen.getByRole("button", { name: "Enter Demo Sandbox" });
    expect(demoButton).toBeEnabled();
    await user.click(demoButton);
    expect(onEnterDemo).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Runs strictly in memory with sample data/i)).toBeInTheDocument();
  });

  it("shows unconfigured-secrets warning, disables unlock form, and keeps Demo Sandbox enabled when configured=false", () => {
    render(
      <LoginView
        configured={false}
        onLogin={vi.fn<(passphrase: string) => Promise<void>>()}
        onEnterDemo={vi.fn<() => void>()}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("OWNER_PASSPHRASE_HASH");
    expect(alert).toHaveTextContent("SESSION_SECRET");
    expect(screen.getByLabelText("Owner passphrase")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Unlock ledger" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Enter Demo Sandbox" })).toBeEnabled();
  });

  it("keeps Enter Demo Sandbox enabled when statusError is present and disables it only while login is submitting", async () => {
    const user = userEvent.setup();
    let resolveLogin: (() => void) | undefined;
    const onLogin = vi.fn<(passphrase: string) => Promise<void>>(
      () =>
        new Promise<void>((resolve) => {
          resolveLogin = resolve;
        }),
    );

    const { rerender } = render(
      <LoginView
        configured={true}
        statusError="Unable to reach the server."
        onLogin={onLogin}
        onEnterDemo={vi.fn<() => void>()}
      />,
    );

    expect(screen.getByRole("button", { name: "Unlock ledger" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Enter Demo Sandbox" })).toBeEnabled();

    rerender(
      <LoginView
        configured={true}
        statusError={null}
        onLogin={onLogin}
        onEnterDemo={vi.fn<() => void>()}
      />,
    );

    await user.type(screen.getByLabelText("Owner passphrase"), "valid-passphrase-16chars");
    await user.click(screen.getByRole("button", { name: "Unlock ledger" }));

    expect(screen.getByRole("button", { name: "Enter Demo Sandbox" })).toBeDisabled();
    resolveLogin?.();
    await screen.findByRole("button", { name: "Enter Demo Sandbox" });
    expect(screen.getByRole("button", { name: "Enter Demo Sandbox" })).toBeEnabled();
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

    render(<LoginView configured={true} onLogin={onLogin} onEnterDemo={vi.fn<() => void>()} />);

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
        onEnterDemo={vi.fn<() => void>()}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent(/Your Owner session expired/i);
    expect(screen.getByLabelText("Owner passphrase")).toBeEnabled();
    expect(screen.getByRole("button", { name: "Unlock ledger" })).toBeEnabled();
  });
});
