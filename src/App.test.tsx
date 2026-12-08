import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vite-plus/test";
import App from "./App.tsx";

describe("App boilerplate", () => {
  it("renders the Kcal Ledger heading", () => {
    render(<App />);
    expect(screen.getByRole("heading", { name: "Kcal Ledger" })).toBeInTheDocument();
  });
});
