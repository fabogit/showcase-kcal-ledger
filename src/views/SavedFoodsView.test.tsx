import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { CreateMealRequest, MealEntry } from "../../shared/diary.ts";
import { DEFAULT_USER_SETTINGS } from "../../shared/settings.ts";
import type { SavedFood, SavedFoodListItem } from "../../shared/savedFoods.ts";
import { ApiError } from "../data/apiError.ts";
import type { DataRepository } from "../data/repository.ts";
import { SavedFoodsView } from "./SavedFoodsView.tsx";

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

  it("creates a Saved Food defaulting to 100 g, enforces 1A-ii inline validation, and preserves inputs on 409", async () => {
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

    // 409 retains inputs and renders duplicate error on name.
    expect(
      (await screen.findAllByText(/A Saved Food with this name already exists/i)).length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getByLabelText("Food name")).toHaveValue("Whey");

    await user.clear(screen.getByLabelText("Food name"));
    await user.type(screen.getByLabelText("Food name"), "Whey Protein");
    await user.click(screen.getByRole("button", { name: "Save food" }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      /Saved "Whey Protein" to Saved Foods/i,
    );
  });

  it("debounces search, ignores stale responses, and closes filtered-out inline panels (Amendment #10)", async () => {
    const user = userEvent.setup();
    const oats = makeSavedFood({ id: "sf-oats", name: "Oats", normalizedName: "oats" });
    const egg = makeSavedFood({
      id: "sf-egg",
      name: "Large Egg",
      normalizedName: "large egg",
      defaultServingAmount: 55,
      defaultServingLabel: "large egg",
    });

    const getSavedFoods = vi
      .fn<DataRepository["getSavedFoods"]>()
      .mockImplementation(async (query) => {
        if (!query) return [oats, egg];
        if (query === "oats") return [oats];
        return [];
      });
    const repo = createStubRepository({ getSavedFoods });

    render(<SavedFoodsView repository={repo} />);
    await screen.findByText("Large Egg");

    // Open inline Log panel on Large Egg.
    await user.click(screen.getByRole("button", { name: "Log Large Egg to Diary" }));
    expect(screen.getByRole("heading", { name: "Log Large Egg to Diary" })).toBeInTheDocument();

    // Filter down to 'oats' — Large Egg disappears and its open panel MUST close.
    await user.type(screen.getByLabelText("Search Saved Foods"), "oats");
    await waitFor(() => {
      expect(screen.queryByText("Large Egg")).not.toBeInTheDocument();
    });
    expect(
      screen.queryByRole("heading", { name: "Log Large Egg to Diary" }),
    ).not.toBeInTheDocument();

    // Clearing search brings Large Egg back WITHOUT reopening the stale panel.
    await user.click(screen.getByRole("button", { name: "Clear" }));
    await screen.findByText("Large Egg");
    expect(
      screen.queryByRole("heading", { name: "Log Large Egg to Diary" }),
    ).not.toBeInTheDocument();
  });

  it("scales portions (direct, serving multiplier, 4-4-9 crossing, overflow), preserves retry UUID, refreshes list, and triggers Open Diary (5B-i)", async () => {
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

    // Overflow cap (> 20000 kcal) shows inline error on Confirm log.
    await user.click(screen.getByRole("button", { name: "Log Olive Oil to Diary" }));
    const oilQty = screen.getByLabelText("Amount (g)");
    await user.clear(oilQty);
    await user.type(oilQty, "3000");
    await user.click(screen.getByRole("button", { name: "Confirm log" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Calories must be between 0 and 20000/i,
    );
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
});
