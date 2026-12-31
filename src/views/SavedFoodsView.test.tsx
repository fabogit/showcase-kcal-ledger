import { StrictMode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { CreateMealRequest, MealEntry } from "../../shared/diary.ts";
import { DEFAULT_USER_SETTINGS } from "../../shared/settings.ts";
import type { SavedFood, SavedFoodListItem } from "../../shared/savedFoods.ts";
import { ApiError } from "../data/apiError.ts";
import type { DataRepository } from "../data/repository.ts";
import { SavedFoodsView } from "./SavedFoodsView.tsx";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSavedFood(overrides: Partial<SavedFoodListItem> = {}): SavedFoodListItem {
  return {
    id: "sf-1",
    name: "Oats",
    normalizedName: "oats",
    referenceAmount: 100,
    referenceUnit: "g",
    defaultServingAmount: null,
    defaultServingLabel: null,
    kcal: 389,
    proteinG: 16.9,
    carbsG: 66.3,
    fatG: 6.9,
    createdAt: "2026-06-15T08:00:00.000Z",
    updatedAt: "2026-06-15T08:00:00.000Z",
    usageCount: 0,
    lastUsedAt: null,
    ...overrides,
  };
}

function makeMeal(input: CreateMealRequest): MealEntry {
  return {
    id: "meal-sf-1",
    clientRequestId: input.clientRequestId,
    entryDate: input.entryDate,
    loggedAt: "2026-06-15T09:00:00.000Z",
    mealSlot: input.mealSlot ?? null,
    name: input.name,
    kcal: input.kcal,
    proteinG: input.proteinG,
    carbsG: input.carbsG,
    fatG: input.fatG,
    source: input.source ?? "saved_food",
    assumption: input.assumption ?? null,
    rawInput: null,
    createdAt: "2026-06-15T09:00:00.000Z",
    updatedAt: "2026-06-15T09:00:00.000Z",
    savedFoodId: input.savedFoodId ?? null,
    loggedAmount: input.loggedAmount ?? null,
    loggedUnit: input.loggedUnit ?? null,
  };
}

function createStubRepository(overrides: Partial<DataRepository> = {}): DataRepository {
  return {
    mode: "owner",
    getSettings: vi.fn<DataRepository["getSettings"]>(async () => ({ ...DEFAULT_USER_SETTINGS })),
    updateSettings: vi.fn<DataRepository["updateSettings"]>(),
    getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(),
    createMeal: vi.fn<DataRepository["createMeal"]>(async (input) => makeMeal(input)),
    updateMeal: vi.fn<DataRepository["updateMeal"]>(),
    deleteMeal: vi.fn<DataRepository["deleteMeal"]>(),
    createHydration: vi.fn<DataRepository["createHydration"]>(),
    updateHydration: vi.fn<DataRepository["updateHydration"]>(),
    deleteHydration: vi.fn<DataRepository["deleteHydration"]>(),
    getSavedFoods: vi.fn<DataRepository["getSavedFoods"]>(async () => []),
    createSavedFood: vi.fn<DataRepository["createSavedFood"]>(
      async (input): Promise<SavedFood> => ({
        id: "sf-created",
        name: input.name,
        normalizedName: input.name.toLowerCase(),
        referenceAmount: input.referenceAmount,
        referenceUnit: input.referenceUnit,
        defaultServingAmount: input.defaultServingAmount ?? null,
        defaultServingLabel: input.defaultServingLabel ?? null,
        kcal: input.kcal,
        proteinG: input.proteinG,
        carbsG: input.carbsG,
        fatG: input.fatG,
        createdAt: "2026-06-15T08:00:00.000Z",
        updatedAt: "2026-06-15T08:00:00.000Z",
      }),
    ),
    updateSavedFood: vi.fn<DataRepository["updateSavedFood"]>(
      async (id, input): Promise<SavedFood> => ({
        ...makeSavedFood({ id }),
        ...input,
        defaultServingAmount: input.defaultServingAmount ?? null,
        defaultServingLabel: input.defaultServingLabel ?? null,
      }),
    ),
    deleteSavedFood: vi.fn<DataRepository["deleteSavedFood"]>(async () => undefined),
    estimateMeal: vi.fn<DataRepository["estimateMeal"]>(),
    searchPublicFoods: vi.fn<DataRepository["searchPublicFoods"]>(async (input) => ({
      query: input.q,
      items: [],
      sourcesQueried: ["open_food_facts"],
      warnings: [],
    })),
    ...overrides,
  };
}

describe("SavedFoodsView UI seam", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("fails coordinately with Retry when getSettings fails on initial load (Amendment #10)", async () => {
    const user = userEvent.setup();
    const getSettings = vi
      .fn<DataRepository["getSettings"]>()
      .mockRejectedValueOnce(new TypeError("NetworkError"))
      .mockResolvedValueOnce({ ...DEFAULT_USER_SETTINGS, timezone: "Europe/Rome" });
    const getSavedFoods = vi
      .fn<DataRepository["getSavedFoods"]>()
      .mockResolvedValue([makeSavedFood()]);
    const repo = createStubRepository({ getSettings, getSavedFoods });

    render(<SavedFoodsView repository={repo} />);

    expect(await screen.findByRole("alert")).toHaveTextContent(/Unable to load Saved Foods/i);
    expect(screen.queryByText("Oats")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Oats")).toBeInTheDocument();
    expect(screen.getByText(/Europe\/Rome/)).toBeInTheDocument();
    expect(getSettings).toHaveBeenCalledTimes(2);
  });

  it("creates a Saved Food defaulting to 100 g, enforces 1A-ii inline validation, and renders a single 409 field alert preserving inputs", async () => {
    const user = userEvent.setup();
    const createSavedFood = vi
      .fn<DataRepository["createSavedFood"]>()
      .mockRejectedValueOnce(
        new ApiError("A Saved Food with this name already exists.", 409, undefined, {
          name: "A Saved Food with this name already exists.",
        }),
      )
      .mockResolvedValueOnce({
        id: "sf-new",
        name: "Whey Protein",
        normalizedName: "whey protein",
        referenceAmount: 100,
        referenceUnit: "g",
        defaultServingAmount: 30,
        defaultServingLabel: "scoop",
        kcal: 400,
        proteinG: 80,
        carbsG: 10,
        fatG: 5,
        createdAt: "2026-06-15T08:00:00.000Z",
        updatedAt: "2026-06-15T08:00:00.000Z",
      });

    const repo = createStubRepository({ createSavedFood });
    render(<SavedFoodsView repository={repo} />);

    expect(
      await screen.findByText(/No Saved Foods yet\. Create one or save a Meal Entry/i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "+ New Saved Food" }));
    expect(screen.getByLabelText("Reference amount")).toHaveValue("100");
    expect(screen.getByLabelText("Reference unit")).toHaveValue("g");

    await user.type(screen.getByLabelText("Food name"), "Whey");
    await user.type(screen.getByLabelText("Default serving label (optional)"), "scoop");
    await user.click(screen.getByRole("button", { name: "Save food" }));

    // 1A-ii inline error before network call.
    expect(await screen.findByText(/Default serving amount is required/i)).toBeInTheDocument();
    expect(createSavedFood).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("Default serving amount (g)"), "30");
    await user.clear(screen.getByLabelText("Calories (kcal)"));
    await user.type(screen.getByLabelText("Calories (kcal)"), "400");
    await user.clear(screen.getByLabelText("Protein (g)"));
    await user.type(screen.getByLabelText("Protein (g)"), "80");
    await user.clear(screen.getByLabelText("Carbs (g)"));
    await user.type(screen.getByLabelText("Carbs (g)"), "10");
    await user.clear(screen.getByLabelText("Fat (g)"));
    await user.type(screen.getByLabelText("Fat (g)"), "5");
    await user.click(screen.getByRole("button", { name: "Save food" }));

    // 409 retains inputs and renders exactly ONE duplicate error alert (no duplicate banner).
    const dupAlerts = await screen.findAllByText(/A Saved Food with this name already exists/i);
    expect(dupAlerts).toHaveLength(1);
    expect(screen.getByLabelText("Food name")).toHaveValue("Whey");

    await user.clear(screen.getByLabelText("Food name"));
    await user.type(screen.getByLabelText("Food name"), "Whey Protein");
    await user.click(screen.getByRole("button", { name: "Save food" }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      /Saved "Whey Protein" to Saved Foods/i,
    );
  });

  it("handles inline Edit CRUD flow (409 preserving inputs, update success, and 404 refresh on edit/delete)", async () => {
    const user = userEvent.setup();
    const oats = makeSavedFood({ id: "sf-oats", name: "Oats", normalizedName: "oats", kcal: 389 });
    const updatedOats = makeSavedFood({
      id: "sf-oats",
      name: "Steel Cut Oats",
      normalizedName: "steel cut oats",
      kcal: 375,
    });
    const staleFood = makeSavedFood({
      id: "sf-stale",
      name: "Deleted Elsewhere",
      normalizedName: "deleted elsewhere",
    });

    let currentList: SavedFoodListItem[] = [oats, staleFood];
    const getSavedFoods = vi.fn<DataRepository["getSavedFoods"]>(async () => currentList);

    const updateSavedFood = vi
      .fn<DataRepository["updateSavedFood"]>()
      .mockRejectedValueOnce(
        new ApiError("A Saved Food with this name already exists.", 409, undefined, {
          name: "A Saved Food with this name already exists.",
        }),
      )
      .mockImplementationOnce(async () => {
        currentList = [updatedOats, staleFood];
        return updatedOats;
      })
      .mockImplementationOnce(async () => {
        currentList = [updatedOats];
        throw new ApiError("Saved Food not found", 404);
      });

    const deleteSavedFood = vi
      .fn<DataRepository["deleteSavedFood"]>()
      .mockImplementationOnce(async () => {
        currentList = [];
        throw new ApiError("Saved Food not found", 404);
      });

    const repo = createStubRepository({ getSavedFoods, updateSavedFood, deleteSavedFood });
    render(
      <StrictMode>
        <SavedFoodsView repository={repo} />
      </StrictMode>,
    );

    await screen.findByText("Oats");

    // Inline Edit -> 409 preserves edited inputs with single alert -> retry succeeds.
    await user.click(screen.getByRole("button", { name: "Edit Oats" }));
    const nameInput = screen.getByLabelText("Food name");
    const kcalInput = screen.getByLabelText("Calories (kcal)");
    await user.clear(nameInput);
    await user.type(nameInput, "Duplicate Name");
    await user.clear(kcalInput);
    await user.type(kcalInput, "375");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    const dupAlerts = await screen.findAllByText(/A Saved Food with this name already exists/i);
    expect(dupAlerts).toHaveLength(1);
    expect(screen.getByLabelText("Food name")).toHaveValue("Duplicate Name");
    expect(screen.getByLabelText("Calories (kcal)")).toHaveValue("375");

    await user.clear(screen.getByLabelText("Food name"));
    await user.type(screen.getByLabelText("Food name"), "Steel Cut Oats");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByRole("status")).toHaveTextContent(/Updated "Steel Cut Oats"/i);
    expect(updateSavedFood).toHaveBeenLastCalledWith(
      "sf-oats",
      expect.objectContaining({ name: "Steel Cut Oats", kcal: 375 }),
    );
    expect(await screen.findByText("Steel Cut Oats")).toBeInTheDocument();

    // Edit 404 closes panel, shows clear notice, and refreshes list.
    await user.click(screen.getByRole("button", { name: "Edit Deleted Elsewhere" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/no longer exists/i);
    await waitFor(() => {
      expect(screen.queryByText("Deleted Elsewhere")).not.toBeInTheDocument();
    });

    // Delete 404 closes confirmation panel and shows notice.
    await user.click(screen.getByRole("button", { name: "Delete Steel Cut Oats" }));
    await user.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/no longer exists/i);
  });

  it("discards out-of-order stale search responses, handles failed search Retry cleanly, and closes all filtered-out panels under StrictMode", async () => {
    const user = userEvent.setup();
    const consoleErrorSpy = vi.spyOn(console, "error");
    const oats = makeSavedFood({ id: "sf-oats", name: "Oats", normalizedName: "oats" });
    const egg = makeSavedFood({
      id: "sf-egg",
      name: "Large Egg",
      normalizedName: "large egg",
      defaultServingAmount: 55,
      defaultServingLabel: "large egg",
    });

    const slowFirstSearch = createDeferred<SavedFoodListItem[]>();
    const fastSecondSearch = createDeferred<SavedFoodListItem[]>();

    let zzzShouldFail = true;
    const getSavedFoods = vi
      .fn<DataRepository["getSavedFoods"]>()
      .mockImplementation(async (query) => {
        if (!query) {
          return [oats, egg];
        }
        if (query === "a") {
          return slowFirstSearch.promise;
        }
        if (query === "ab") {
          return fastSecondSearch.promise;
        }
        if (query === "oats") {
          return [oats];
        }
        if (query === "zzz") {
          if (zzzShouldFail) {
            zzzShouldFail = false;
            throw new TypeError("Search offline");
          }
          return [];
        }
        return [];
      });

    const deleteSavedFood = vi
      .fn<DataRepository["deleteSavedFood"]>()
      .mockRejectedValueOnce(new TypeError("Delete failed"));

    const repo = createStubRepository({ getSavedFoods, deleteSavedFood });
    render(
      <StrictMode>
        <SavedFoodsView repository={repo} />
      </StrictMode>,
    );

    await screen.findByText("Large Egg");
    const searchInput = screen.getByLabelText("Search Saved Foods");
    expect(searchInput).toHaveAttribute("maxLength", "200");

    // 1. Out-of-order search race: "a" starts first, "ab" starts second & resolves first.
    await user.type(searchInput, "a");
    await waitFor(() => expect(getSavedFoods).toHaveBeenCalledWith("a"));

    await user.type(searchInput, "b");
    await waitFor(() => expect(getSavedFoods).toHaveBeenCalledWith("ab"));

    fastSecondSearch.resolve([egg]);
    await waitFor(() => {
      expect(screen.queryByText("Oats")).not.toBeInTheDocument();
      expect(screen.getByText("Large Egg")).toBeInTheDocument();
    });

    // Late stale response for "a" must be discarded by requestSeqRef.
    slowFirstSearch.resolve([oats]);
    await Promise.resolve();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(screen.getByText("Large Egg")).toBeInTheDocument();
    expect(screen.queryByText("Oats")).not.toBeInTheDocument();

    // Clear restores both items.
    await user.click(screen.getByRole("button", { name: "Clear" }));
    await screen.findByText("Oats");

    // 2. Open inline Edit panel on Large Egg -> filter out -> must close cleanly without StrictMode errors.
    await user.click(screen.getByRole("button", { name: "Edit Large Egg" }));
    expect(screen.getByRole("button", { name: "Save changes" })).toBeInTheDocument();
    await user.type(searchInput, "oats");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument(),
    );
    await user.click(screen.getByRole("button", { name: "Clear" }));
    await screen.findByText("Large Egg");
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();

    // 3. Trigger deleteError on Large Egg -> filter out -> must clear both Confirm delete AND stale deleteError.
    await user.click(screen.getByRole("button", { name: "Delete Large Egg" }));
    await user.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(await screen.findByText(/Unable to delete Saved Food/i)).toBeInTheDocument();

    await user.type(searchInput, "oats");
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Confirm delete" })).not.toBeInTheDocument();
      expect(screen.queryByText(/Unable to delete Saved Food/i)).not.toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: "Clear" }));
    await screen.findByText("Large Egg");
    expect(screen.queryByRole("button", { name: "Confirm delete" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Unable to delete Saved Food/i)).not.toBeInTheDocument();

    // 4. Failed search shows Retry banner WITHOUT misleading "No Saved Foods match" text.
    await user.type(searchInput, "zzz");
    expect(await screen.findByRole("alert")).toHaveTextContent(/Unable to search Saved Foods/i);
    expect(screen.queryByText(/No Saved Foods match/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(/No Saved Foods match "zzz"/i)).toBeInTheDocument();

    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it("scales portions (direct, serving multiplier, 4-4-9 crossing, live overflow & underflow a11y), preserves retry UUID, refreshes list, and triggers Open Diary (5B-i)", async () => {
    const user = userEvent.setup();
    const onOpenDiary = vi.fn<(date: string) => void>();
    const egg = makeSavedFood({
      id: "sf-egg",
      name: "Large Egg",
      normalizedName: "large egg",
      referenceAmount: 100,
      referenceUnit: "g",
      defaultServingAmount: 55,
      defaultServingLabel: "large egg",
      kcal: 143,
      proteinG: 12.6,
      carbsG: 0.7,
      fatG: 9.5,
      usageCount: 1,
    });
    const oil = makeSavedFood({
      id: "sf-oil",
      name: "Olive Oil",
      normalizedName: "olive oil",
      referenceAmount: 100,
      referenceUnit: "g",
      kcal: 884,
      proteinG: 0,
      carbsG: 0,
      fatG: 100,
    });
    const lowKcal = makeSavedFood({
      id: "sf-low",
      name: "Tonic",
      normalizedName: "tonic",
      referenceAmount: 100,
      referenceUnit: "ml",
      kcal: 49,
      proteinG: 0,
      carbsG: 0,
      fatG: 0,
    });

    const createMeal = vi
      .fn<DataRepository["createMeal"]>()
      .mockRejectedValueOnce(new TypeError("Offline"))
      .mockImplementationOnce(async (input) => makeMeal(input));

    const getSavedFoods = vi
      .fn<DataRepository["getSavedFoods"]>()
      .mockResolvedValueOnce([egg, oil, lowKcal])
      .mockResolvedValueOnce([{ ...egg, usageCount: 2 }, oil, lowKcal]);

    const repo = createStubRepository({ getSavedFoods, createMeal });
    render(<SavedFoodsView repository={repo} onOpenDiary={onOpenDiary} />);
    await screen.findByText("Large Egg");

    // 4-4-9 threshold crossing when scaled up: 49 kcal/100ml -> 98 kcal/200ml warns.
    await user.click(screen.getByRole("button", { name: "Log Tonic to Diary" }));
    const tonicQty = screen.getByLabelText("Amount (ml)");
    await user.clear(tonicQty);
    await user.type(tonicQty, "200");
    expect(screen.getByText(/Macro Consistency Warning/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    // Live overflow cap (> 20000 kcal) and tiny-quantity underflow (0.0001 -> 0) disable Confirm log with a11y wiring.
    await user.click(screen.getByRole("button", { name: "Log Olive Oil to Diary" }));
    const oilQty = screen.getByLabelText("Amount (g)");
    await user.clear(oilQty);
    await user.type(oilQty, "3000");
    expect(screen.getByRole("alert")).toHaveTextContent(/Calories must be between 0 and 20000/i);
    expect(screen.getByRole("button", { name: "Confirm log" })).toBeDisabled();
    expect(oilQty).toHaveAttribute("aria-invalid", "true");
    expect(oilQty).toHaveAttribute("aria-describedby", "log-qty-sf-oil-error");

    await user.clear(oilQty);
    await user.type(oilQty, "0.0001");
    expect(screen.getByRole("alert")).toHaveTextContent(/Quantity is too small to log/i);
    expect(screen.getByRole("button", { name: "Confirm log" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    // Default serving multiplier: 2 x 55 g = 110 g, 157 kcal, stable UUID on Retry.
    await user.click(screen.getByRole("button", { name: "Log Large Egg to Diary" }));
    const eggQty = screen.getByLabelText(/Servings \(large egg\)/i);
    await user.clear(eggQty);
    await user.type(eggQty, "2");
    fireEvent.change(screen.getByLabelText("Diary date"), { target: { value: "2026-06-14" } });

    expect(screen.getByText("157 kcal")).toBeInTheDocument();
    expect(screen.getByText(/Resolved: 110 g/)).toBeInTheDocument();
    expect(screen.getByText("2 × large egg (110 g)")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Confirm log" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Unable to log Saved Food/i);

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      /Logged "Large Egg" \(110 g\) to 2026-06-14/i,
    );

    // Retry retained exact same clientRequestId UUID.
    expect(createMeal).toHaveBeenCalledTimes(2);
    expect(createMeal.mock.calls[0]?.[0].clientRequestId).toBe(
      createMeal.mock.calls[1]?.[0].clientRequestId,
    );
    expect(createMeal.mock.calls[1]?.[0]).toMatchObject({
      source: "saved_food",
      savedFoodId: "sf-egg",
      loggedAmount: 110,
      loggedUnit: "g",
      kcal: 157,
      assumption: "2 × large egg (110 g)",
      entryDate: "2026-06-14",
    });

    // Usage count refreshed.
    expect(await screen.findByText("Logged 2 times")).toBeInTheDocument();

    // 5B-i jump button passes exact target date.
    await user.click(screen.getByRole("button", { name: "Open Diary" }));
    expect(onOpenDiary).toHaveBeenCalledWith("2026-06-14");
  });

  it("shows two-step delete snapshot notice and forwards mid-session 401", async () => {
    const user = userEvent.setup();
    const onUnauthorized = vi.fn<() => void>();
    const food = makeSavedFood({ id: "sf-del", name: "Banana", normalizedName: "banana" });
    const deleteSavedFood = vi
      .fn<DataRepository["deleteSavedFood"]>()
      .mockRejectedValueOnce(new ApiError("Unauthorized", 401))
      .mockResolvedValueOnce(undefined);
    const getSavedFoods = vi
      .fn<DataRepository["getSavedFoods"]>()
      .mockResolvedValueOnce([food])
      .mockResolvedValueOnce([]);
    const repo = createStubRepository({ getSavedFoods, deleteSavedFood });

    render(<SavedFoodsView repository={repo} onUnauthorized={onUnauthorized} />);
    await screen.findByText("Banana");

    const card = screen.getByText("Banana").closest("li") as HTMLElement;
    await user.click(within(card).getByRole("button", { name: "Delete Banana" }));
    expect(
      within(card).getByText(
        /Deleting this Saved Food will not alter previously logged Meal Entries/i,
      ),
    ).toBeInTheDocument();

    await user.click(within(card).getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));

    await user.click(within(card).getByRole("button", { name: "Confirm delete" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/Deleted "Banana"/i);
  });

  it("shows opt-in disabled notice with Open Settings link when public datasets are off", async () => {
    const user = userEvent.setup();
    const onOpenSettings = vi.fn<() => void>();
    const searchPublicFoods = vi.fn<DataRepository["searchPublicFoods"]>();
    const repo = createStubRepository({ searchPublicFoods });

    render(<SavedFoodsView repository={repo} onOpenSettings={onOpenSettings} />);
    await screen.findByRole("button", { name: "Import from public database" });

    await user.click(screen.getByRole("button", { name: "Import from public database" }));
    expect(screen.getByText(/Public nutrition dataset lookups are disabled/i)).toBeInTheDocument();
    expect(searchPublicFoods).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Open Settings" }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("searches, inspects, edits, handles 409 duplicate, discards stale races, and aborts on unmount", async () => {
    const user = userEvent.setup();
    const first = createDeferred<Awaited<ReturnType<DataRepository["searchPublicFoods"]>>>();
    const second = createDeferred<Awaited<ReturnType<DataRepository["searchPublicFoods"]>>>();
    const capturedSignals: AbortSignal[] = [];

    const searchPublicFoods = vi
      .fn<DataRepository["searchPublicFoods"]>()
      .mockImplementation((_input, signal) => {
        if (signal) {
          capturedSignals.push(signal);
        }
        return capturedSignals.length === 1 ? first.promise : second.promise;
      });

    const createSavedFood = vi
      .fn<DataRepository["createSavedFood"]>()
      .mockRejectedValueOnce(
        new ApiError("A Saved Food with this name already exists.", 409, undefined, {
          name: "A Saved Food with this name already exists.",
        }),
      )
      .mockResolvedValueOnce({
        id: "sf-imported",
        name: "Rolled Oats (Mill Co)",
        normalizedName: "rolled oats (mill co)",
        referenceAmount: 100,
        referenceUnit: "g",
        defaultServingAmount: 50,
        defaultServingLabel: "50 g",
        kcal: 389,
        proteinG: 17,
        carbsG: 66.3,
        fatG: 6.9,
        createdAt: "2026-06-15T08:00:00.000Z",
        updatedAt: "2026-06-15T08:00:00.000Z",
      });

    const repo = createStubRepository({
      getSettings: vi.fn<DataRepository["getSettings"]>(async () => ({
        ...DEFAULT_USER_SETTINGS,
        enablePublicDatasets: true,
      })),
      searchPublicFoods,
      createSavedFood,
    });

    const { unmount } = render(<SavedFoodsView repository={repo} />);
    await screen.findByRole("button", { name: "Import from public database" });
    await user.click(screen.getByRole("button", { name: "Import from public database" }));

    const searchBox = screen.getByLabelText("Food name or barcode");
    expect(searchBox.closest("form")).toBeNull();

    await user.type(searchBox, "old");
    await user.click(screen.getByRole("button", { name: "Search" }));
    await user.clear(searchBox);
    await user.type(searchBox, "oats");
    await user.click(screen.getByRole("button", { name: "Search" }));

    expect(capturedSignals[0]?.aborted).toBe(true);

    second.resolve({
      query: "oats",
      items: [
        {
          provider: "open_food_facts",
          externalId: "123456",
          name: "Rolled Oats",
          brand: "Mill Co",
          referenceAmount: 100,
          referenceUnit: "g",
          defaultServingAmount: 50,
          defaultServingLabel: "50 g",
          kcal: 389,
          proteinG: 16.9,
          carbsG: 66.3,
          fatG: 6.9,
          incompleteMacros: true,
          macroConsistency: {
            expectedKcal: 395,
            deltaKcal: 6,
            discrepancyRatio: 6 / 389,
            hasWarning: false,
          },
        },
      ],
      sourcesQueried: ["open_food_facts"],
      warnings: [],
    });
    expect(await screen.findByText("Rolled Oats")).toBeInTheDocument();
    expect(screen.getByText("Incomplete macros")).toBeInTheDocument();

    // Late older response must NOT overwrite current results.
    first.resolve({
      query: "old",
      items: [
        {
          provider: "usda_fdc",
          externalId: "999",
          name: "Stale Result Item",
          brand: null,
          referenceAmount: 100,
          referenceUnit: "g",
          defaultServingAmount: null,
          defaultServingLabel: null,
          kcal: 100,
          proteinG: 1,
          carbsG: 10,
          fatG: 1,
          incompleteMacros: false,
          macroConsistency: {
            expectedKcal: 53,
            deltaKcal: 47,
            discrepancyRatio: 0.47,
            hasWarning: true,
          },
        },
      ],
      sourcesQueried: ["usda_fdc"],
      warnings: [],
    });
    await waitFor(() => expect(screen.queryByText("Stale Result Item")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Inspect & import Rolled Oats" }));
    const nameInput = screen.getByLabelText("Food name");
    const proteinInput = screen.getByLabelText("Protein (g)");
    expect(nameInput).toHaveValue("Rolled Oats");
    await user.clear(proteinInput);
    await user.type(proteinInput, "17");
    await user.click(screen.getByRole("button", { name: "Save food" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/already exists/i);
    await user.clear(nameInput);
    await user.type(nameInput, "Rolled Oats (Mill Co)");
    await user.click(screen.getByRole("button", { name: "Save food" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      /Saved "Rolled Oats \(Mill Co\)" to Saved Foods/i,
    );

    unmount();
  });

  it("aborts an active public dataset search when SavedFoodsView unmounts", async () => {
    const user = userEvent.setup();
    let capturedSignal: AbortSignal | undefined;
    const pending = createDeferred<Awaited<ReturnType<DataRepository["searchPublicFoods"]>>>();
    const repo = createStubRepository({
      getSettings: vi.fn<DataRepository["getSettings"]>(async () => ({
        ...DEFAULT_USER_SETTINGS,
        enablePublicDatasets: true,
      })),
      searchPublicFoods: vi.fn<DataRepository["searchPublicFoods"]>((_input, signal) => {
        capturedSignal = signal;
        return pending.promise;
      }),
    });

    const { unmount } = render(<SavedFoodsView repository={repo} />);
    await screen.findByRole("button", { name: "Import from public database" });
    await user.click(screen.getByRole("button", { name: "Import from public database" }));
    await user.type(screen.getByLabelText("Food name or barcode"), "yogurt");
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(capturedSignal?.aborted).toBe(false);

    unmount();
    expect(capturedSignal?.aborted).toBe(true);
  });

  it("aborts an active public dataset search when clicking Close on PublicFoodSearchPanel", async () => {
    const user = userEvent.setup();
    let capturedSignal: AbortSignal | undefined;
    const pending = createDeferred<Awaited<ReturnType<DataRepository["searchPublicFoods"]>>>();
    const repo = createStubRepository({
      getSettings: vi.fn<DataRepository["getSettings"]>(async () => ({
        ...DEFAULT_USER_SETTINGS,
        enablePublicDatasets: true,
      })),
      searchPublicFoods: vi.fn<DataRepository["searchPublicFoods"]>((_input, signal) => {
        capturedSignal = signal;
        return pending.promise;
      }),
    });

    render(<SavedFoodsView repository={repo} />);
    await screen.findByRole("button", { name: "Import from public database" });
    await user.click(screen.getByRole("button", { name: "Import from public database" }));
    await user.type(screen.getByLabelText("Food name or barcode"), "milk");
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(capturedSignal?.aborted).toBe(false);

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(capturedSignal?.aborted).toBe(true);
  });
});
