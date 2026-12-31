import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { CreateMealRequest, DailySnapshot, MealEntry } from "../../shared/diary.ts";
import type { CreateHydrationRequest, HydrationEntry } from "../../shared/hydration.ts";
import { computeDailySummary } from "../../shared/nutrition.ts";
import { DEFAULT_USER_SETTINGS, type UserSettings } from "../../shared/settings.ts";
import { ApiError } from "../data/apiError.ts";
import type { DataRepository } from "../data/repository.ts";
import { DiaryView } from "./DiaryView.tsx";

function makeSnapshot(
  date: string,
  meals: MealEntry[] = [],
  settingsOverrides: Partial<UserSettings> = {},
  hydration: HydrationEntry[] = [],
): DailySnapshot {
  const settings: UserSettings = { ...DEFAULT_USER_SETTINGS, ...settingsOverrides };
  return {
    date,
    meals,
    hydration,
    settings,
    summary: computeDailySummary(date, meals, hydration, settings),
  };
}

function makeHydration(overrides: Partial<HydrationEntry> = {}): HydrationEntry {
  return {
    id: "hyd-1",
    clientRequestId: "22222222-2222-4222-8222-222222222222",
    entryDate: "2026-06-15",
    loggedAt: "2026-06-15T08:30:00.000Z",
    amountMl: 250,
    source: "quick_add",
    createdAt: "2026-06-15T08:30:00.000Z",
    updatedAt: "2026-06-15T08:30:00.000Z",
    ...overrides,
  };
}

function makeMeal(overrides: Partial<MealEntry> = {}): MealEntry {
  return {
    id: "meal-1",
    clientRequestId: "11111111-1111-4111-8111-111111111111",
    entryDate: "2026-06-15",
    loggedAt: "2026-06-15T08:00:00.000Z",
    mealSlot: "breakfast",
    name: "Oatmeal",
    kcal: 350,
    proteinG: 14,
    carbsG: 56,
    fatG: 7,
    source: "user",
    assumption: null,
    rawInput: null,
    createdAt: "2026-06-15T08:00:00.000Z",
    updatedAt: "2026-06-15T08:00:00.000Z",
    savedFoodId: null,
    loggedAmount: null,
    loggedUnit: null,
    ...overrides,
  };
}

function createStubRepository(overrides: Partial<DataRepository> = {}): DataRepository {
  return {
    mode: "owner",
    getSettings: vi.fn<DataRepository["getSettings"]>(async () => ({ ...DEFAULT_USER_SETTINGS })),
    updateSettings: vi.fn<DataRepository["updateSettings"]>(async (input) => ({
      ...input,
      updatedAt: "2026-06-15T08:00:00.000Z",
    })),
    getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async (date?: string) =>
      makeSnapshot(date ?? "2026-06-15"),
    ),
    createMeal: vi.fn<DataRepository["createMeal"]>(async (input: CreateMealRequest) =>
      makeMeal({
        id: "created-1",
        clientRequestId: input.clientRequestId,
        entryDate: input.entryDate,
        mealSlot: input.mealSlot ?? null,
        name: input.name,
        kcal: input.kcal,
        proteinG: input.proteinG,
        carbsG: input.carbsG,
        fatG: input.fatG,
        source: input.source ?? "user",
        assumption: input.assumption ?? null,
      }),
    ),
    updateMeal: vi.fn<DataRepository["updateMeal"]>(async (id, input) =>
      makeMeal({ id, ...input }),
    ),
    deleteMeal: vi.fn<DataRepository["deleteMeal"]>(async () => undefined),
    createHydration: vi.fn<DataRepository["createHydration"]>(
      async (input: CreateHydrationRequest) =>
        makeHydration({
          id: `hyd-created-${input.clientRequestId.slice(0, 8)}`,
          clientRequestId: input.clientRequestId,
          entryDate: input.entryDate,
          amountMl: input.amountMl,
          source: input.source ?? "manual",
        }),
    ),
    updateHydration: vi.fn<DataRepository["updateHydration"]>(async (id, input) =>
      makeHydration({ id, ...input }),
    ),
    deleteHydration: vi.fn<DataRepository["deleteHydration"]>(async () => undefined),
    getSavedFoods: vi.fn<DataRepository["getSavedFoods"]>(async () => []),
    createSavedFood: vi.fn<DataRepository["createSavedFood"]>(async (input) => ({
      id: "sf-from-meal-1",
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
    })),
    updateSavedFood: vi.fn<DataRepository["updateSavedFood"]>(),
    deleteSavedFood: vi.fn<DataRepository["deleteSavedFood"]>(),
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

describe("DiaryView UI seam", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("renders Daily Targets progress, Meal Slot grouping with subtotals, and Macro Consistency Warning badges", async () => {
    const breakfastMeal = makeMeal({
      id: "m-1",
      name: "Oatmeal",
      mealSlot: "breakfast",
      kcal: 350,
      proteinG: 14,
      carbsG: 56,
      fatG: 7,
    });
    const wineMeal = makeMeal({
      id: "m-2",
      name: "Dry red wine",
      mealSlot: "dinner",
      kcal: 125,
      proteinG: 0.1,
      carbsG: 3.8,
      fatG: 0,
      loggedAt: "2026-06-15T19:30:00.000Z",
    });
    const uncategorized = makeMeal({
      id: "m-3",
      name: "Mystery bite",
      mealSlot: null,
      kcal: 100,
      proteinG: 5,
      carbsG: 10,
      fatG: 4,
      loggedAt: "2026-06-15T21:00:00.000Z",
    });

    const repo = createStubRepository({
      getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async () =>
        makeSnapshot("2026-06-15", [breakfastMeal, wineMeal, uncategorized], {
          dailyKcalTarget: 2000,
          timezone: "Europe/Rome",
        }),
      ),
    });

    render(<DiaryView repository={repo} />);

    expect(screen.getByText(/Loading Diary Day/i)).toBeInTheDocument();
    expect(await screen.findByText("575 / 2000 kcal")).toBeInTheDocument();

    const breakfastSection = screen.getByRole("region", { name: "Breakfast" });
    expect(within(breakfastSection).getByText("350 kcal total")).toBeInTheDocument();
    expect(within(breakfastSection).getByText("Oatmeal")).toBeInTheDocument();
    expect(within(breakfastSection).queryByText("user")).not.toBeInTheDocument();

    const dinnerSection = screen.getByRole("region", { name: "Dinner" });
    expect(within(dinnerSection).getByText("125 kcal total")).toBeInTheDocument();
    expect(within(dinnerSection).getByText("Macro check")).toBeInTheDocument();
    expect(
      within(dinnerSection).getByText("4-4-9 estimate: ~16 kcal (differs by 109 kcal)"),
    ).toBeInTheDocument();

    const uncatSection = screen.getByRole("region", { name: "Uncategorized" });
    expect(within(uncatSection).getByText("100 kcal total")).toBeInTheDocument();
    expect(within(uncatSection).getByText("Mystery bite")).toBeInTheDocument();
  });

  it("displays unclamped over-target calorie percentage chip while clamping progress bar value", async () => {
    const repo = createStubRepository({
      getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async () =>
        makeSnapshot("2026-06-15", [makeMeal({ id: "m-over", name: "Feast", kcal: 2500 })], {
          dailyKcalTarget: 2000,
        }),
      ),
    });

    render(<DiaryView repository={repo} />);
    expect(await screen.findByText("2500 / 2000 kcal")).toBeInTheDocument();
    expect(screen.getByText("125%")).toBeInTheDocument();
    expect(screen.getByText("500 kcal over target")).toBeInTheDocument();
    const progress = screen.getByLabelText("Daily calories progress");
    expect(progress).toHaveAttribute("value", "2000");
    expect(progress).toHaveAttribute("max", "2000");
  });

  it("navigates Previous/Next/Today/date picker and ignores stale out-of-order responses", async () => {
    const user = userEvent.setup();
    vi.setSystemTime(new Date("2026-06-15T12:00:00.000Z"));

    let resolveDay14!: (snapshot: DailySnapshot) => void;
    const getDailySnapshot = vi.fn<DataRepository["getDailySnapshot"]>((date?: string) => {
      if (!date || date === "2026-06-15") {
        return Promise.resolve(makeSnapshot("2026-06-15", [makeMeal({ name: "Today lunch" })]));
      }
      if (date === "2026-06-14") {
        return new Promise<DailySnapshot>((resolve) => {
          resolveDay14 = resolve;
        });
      }
      return Promise.resolve(
        makeSnapshot(date, [makeMeal({ id: "m-13", entryDate: date, name: "Day 13 meal" })]),
      );
    });

    const repo = createStubRepository({ getDailySnapshot });
    render(<DiaryView repository={repo} />);

    expect(await screen.findByText("Today lunch")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Today" })).toBeDisabled();

    // Navigate to 2026-06-14 (stays pending).
    await user.click(screen.getByRole("button", { name: "Previous day" }));
    // Quickly pick 2026-06-13 before 2026-06-14 resolves.
    const dateInput = screen.getByLabelText("Diary date");
    fireEvent.change(dateInput, { target: { value: "2026-06-13" } });

    expect(await screen.findByText("Day 13 meal")).toBeInTheDocument();

    // Resolve stale 2026-06-14 response — must be ignored.
    resolveDay14(makeSnapshot("2026-06-14", [makeMeal({ name: "Stale day 14 meal" })]));
    await waitFor(() => {
      expect(screen.queryByText("Stale day 14 meal")).not.toBeInTheDocument();
    });
    expect(screen.getByText("Day 13 meal")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Today" }));
    expect(await screen.findByText("Today lunch")).toBeInTheDocument();
  });

  it("pre-selects smart default Meal Slot, validates strictly, warns non-blockingly, preserves clientRequestId on unchanged Retry, and rotates on edit/close/success", async () => {
    const user = userEvent.setup();
    // 2026-06-15 17:30 UTC is 19:30 in Europe/Rome -> default slot "dinner".
    vi.setSystemTime(new Date("2026-06-15T17:30:00.000Z"));

    const sentIds: string[] = [];
    let failNextCreate = true;
    let nextId = 0;
    const createMeal = vi.fn<DataRepository["createMeal"]>(async (input: CreateMealRequest) => {
      sentIds.push(input.clientRequestId);
      if (failNextCreate) {
        failNextCreate = false;
        throw new TypeError("Offline");
      }
      nextId += 1;
      return makeMeal({
        id: `saved-${nextId}`,
        clientRequestId: input.clientRequestId,
        entryDate: input.entryDate,
        mealSlot: input.mealSlot ?? null,
        name: input.name,
        kcal: input.kcal,
        proteinG: input.proteinG,
        carbsG: input.carbsG,
        fatG: input.fatG,
      });
    });

    const repo = createStubRepository({
      getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async () =>
        makeSnapshot("2026-06-15", [], { timezone: "Europe/Rome" }),
      ),
      createMeal,
    });

    render(<DiaryView repository={repo} />);
    await screen.findByText("0 / 2000 kcal");

    await user.click(screen.getByRole("button", { name: "Add meal" }));
    expect(screen.getByLabelText("Meal slot")).toHaveValue("dinner");

    // Empty name & empty calories must fail validation without coercing "" to 0.
    await user.clear(screen.getByLabelText("Calories (kcal)"));
    await user.click(screen.getByRole("button", { name: "Save meal" }));
    expect(screen.getByText(/Meal name is required/i)).toBeInTheDocument();
    expect(screen.getByText(/Calories is required/i)).toBeInTheDocument();
    expect(createMeal).not.toHaveBeenCalled();

    // Enter alcohol edge case triggering non-blocking Macro Consistency Warning.
    await user.type(screen.getByLabelText("Meal name"), "Dry red wine");
    await user.type(screen.getByLabelText("Calories (kcal)"), "125");
    await user.clear(screen.getByLabelText("Protein (g)"));
    await user.type(screen.getByLabelText("Protein (g)"), "0.1");
    await user.clear(screen.getByLabelText("Carbs (g)"));
    await user.type(screen.getByLabelText("Carbs (g)"), "3.8");

    expect(screen.getByText(/Macro Consistency Warning/i)).toBeInTheDocument();

    // First submit fails (network error).
    await user.click(screen.getByRole("button", { name: "Save meal" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Unable to save meal/i);
    expect(screen.getByLabelText("Meal name")).toHaveValue("Dry red wine");

    // Retry unchanged -> MUST reuse exact same clientRequestId.
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("125 / 2000 kcal")).toBeInTheDocument();
    expect(sentIds).toHaveLength(2);
    expect(sentIds[1]).toBe(sentIds[0]);

    // Opening Add meal again after success -> MUST rotate clientRequestId.
    failNextCreate = true;
    await user.click(screen.getByRole("button", { name: "Add meal" }));
    await user.type(screen.getByLabelText("Meal name"), "Apple");
    await user.clear(screen.getByLabelText("Calories (kcal)"));
    await user.type(screen.getByLabelText("Calories (kcal)"), "95");
    await user.click(screen.getByRole("button", { name: "Save meal" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Unable to save meal/i);
    expect(sentIds[2]).not.toBe(sentIds[1]);

    // Editing a field after failure -> MUST rotate clientRequestId.
    await user.type(screen.getByLabelText("Meal name"), " pie");
    await user.click(screen.getByRole("button", { name: "Save meal" }));
    expect(await screen.findByText("220 / 2000 kcal")).toBeInTheDocument();
    expect(sentIds[3]).not.toBe(sentIds[2]);

    // Closing and reopening Add meal -> MUST rotate clientRequestId.
    failNextCreate = true;
    await user.click(screen.getByRole("button", { name: "Add meal" }));
    await user.type(screen.getByLabelText("Meal name"), "Tea");
    await user.click(screen.getByRole("button", { name: "Save meal" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Unable to save meal/i);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Add meal" }));
    await user.type(screen.getByLabelText("Meal name"), "Tea");
    await user.click(screen.getByRole("button", { name: "Save meal" }));
    expect(await screen.findByText("Tea")).toBeInTheDocument();
    expect(sentIds[5]).not.toBe(sentIds[4]);
  });

  it("keeps current day snapshot untouched on cross-date add and offers View link", async () => {
    const user = userEvent.setup();
    const repo = createStubRepository({
      getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async (date?: string) => {
        if (date === "2026-06-14") {
          return makeSnapshot("2026-06-14", [
            makeMeal({ id: "m-14", entryDate: "2026-06-14", name: "Yesterday toast", kcal: 200 }),
          ]);
        }
        return makeSnapshot("2026-06-15", [makeMeal({ name: "Today eggs", kcal: 300 })]);
      }),
      createMeal: vi.fn<DataRepository["createMeal"]>(async (input) =>
        makeMeal({
          id: "m-14",
          clientRequestId: input.clientRequestId,
          entryDate: "2026-06-14",
          name: input.name,
          kcal: input.kcal,
          proteinG: input.proteinG,
          carbsG: input.carbsG,
          fatG: input.fatG,
          mealSlot: input.mealSlot ?? null,
        }),
      ),
    });

    render(<DiaryView repository={repo} />);
    expect(await screen.findByText("300 / 2000 kcal")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add meal" }));
    await user.type(screen.getByLabelText("Meal name"), "Yesterday toast");
    const dateInput = screen.getByLabelText("Meal date");
    await user.clear(dateInput);
    await user.type(dateInput, "2026-06-14");
    await user.clear(screen.getByLabelText("Calories (kcal)"));
    await user.type(screen.getByLabelText("Calories (kcal)"), "200");
    await user.click(screen.getByRole("button", { name: "Save meal" }));

    // Current day must stay at 300 kcal!
    expect(await screen.findByRole("status")).toHaveTextContent(/2026-06-14/);
    expect(screen.getByText("300 / 2000 kcal")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "View 2026-06-14" }));
    expect(await screen.findByText("Yesterday toast")).toBeInTheDocument();
  });

  it("deletes a meal with two-step confirmation and recovers from transient delete failure with Retry", async () => {
    const user = userEvent.setup();
    const initialMeal = makeMeal({ id: "m-1", name: "Oatmeal", kcal: 350, mealSlot: "breakfast" });
    const deleteMeal = vi
      .fn<DataRepository["deleteMeal"]>()
      .mockRejectedValueOnce(new TypeError("Offline"))
      .mockResolvedValueOnce(undefined);

    const repo = createStubRepository({
      getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async () =>
        makeSnapshot("2026-06-15", [initialMeal]),
      ),
      deleteMeal,
    });

    render(<DiaryView repository={repo} />);
    expect(await screen.findByText("350 / 2000 kcal")).toBeInTheDocument();

    // Two-step delete with transient network error + Retry preserving meal.
    await user.click(screen.getByRole("button", { name: "Delete Oatmeal" }));
    await user.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Unable to delete meal/i);
    expect(screen.getByText("Oatmeal")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("0 / 2000 kcal")).toBeInTheDocument();
  });

  it("edits a meal on the same Diary Day (changing slot and macros), updates DailySummary and slot subtotals, and recovers from Edit failure with Retry", async () => {
    const user = userEvent.setup();
    const oatmeal = makeMeal({
      id: "m-1",
      name: "Oatmeal",
      kcal: 350,
      proteinG: 14,
      carbsG: 56,
      fatG: 7,
      mealSlot: "breakfast",
    });
    const salad = makeMeal({
      id: "m-2",
      name: "Salad",
      kcal: 450,
      proteinG: 35,
      carbsG: 20,
      fatG: 25,
      mealSlot: "lunch",
      loggedAt: "2026-06-15T12:30:00.000Z",
    });

    const updateMeal = vi
      .fn<DataRepository["updateMeal"]>()
      .mockRejectedValueOnce(new TypeError("Offline"))
      .mockImplementationOnce(async (id, input) => ({
        ...oatmeal,
        id,
        ...input,
      }));

    const repo = createStubRepository({
      getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async () =>
        makeSnapshot("2026-06-15", [oatmeal, salad]),
      ),
      updateMeal,
    });

    render(<DiaryView repository={repo} />);
    expect(await screen.findByText("800 / 2000 kcal")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Edit Oatmeal" }));
    await user.selectOptions(screen.getByLabelText("Meal slot"), "lunch");
    await user.clear(screen.getByLabelText("Calories (kcal)"));
    await user.type(screen.getByLabelText("Calories (kcal)"), "420");
    await user.clear(screen.getByLabelText("Protein (g)"));
    await user.type(screen.getByLabelText("Protein (g)"), "20");

    // Transient Edit failure keeps form values and totals unchanged.
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Unable to update meal/i);
    expect(screen.getByLabelText("Calories (kcal)")).toHaveValue("420");
    expect(screen.getByText("800 / 2000 kcal")).toBeInTheDocument();

    // Retry succeeds and updates DailySummary + moved slot subtotal immediately.
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("870 / 2000 kcal")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Breakfast" })).not.toBeInTheDocument();

    const lunchSection = screen.getByRole("region", { name: "Lunch" });
    expect(within(lunchSection).getByText("870 kcal total")).toBeInTheDocument();
    expect(within(lunchSection).getByText("Oatmeal")).toBeInTheDocument();
    expect(within(lunchSection).getByText("Salad")).toBeInTheDocument();
  });

  it("does not remove a moved meal or corrupt DailySummary when Owner navigates to destination date while PATCH is in flight", async () => {
    const user = userEvent.setup();
    const initialMeal = makeMeal({ id: "m-1", name: "Oatmeal", kcal: 350, mealSlot: "breakfast" });
    const movedMeal = makeMeal({
      id: "m-1",
      entryDate: "2026-06-14",
      name: "Oatmeal",
      kcal: 400,
      mealSlot: "breakfast",
    });

    let resolvePatch!: (meal: MealEntry) => void;
    const updateMeal = vi.fn<DataRepository["updateMeal"]>(
      () =>
        new Promise<MealEntry>((resolve) => {
          resolvePatch = resolve;
        }),
    );

    const repo = createStubRepository({
      getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async (date?: string) =>
        date === "2026-06-14"
          ? makeSnapshot("2026-06-14", [movedMeal])
          : makeSnapshot("2026-06-15", [initialMeal]),
      ),
      updateMeal,
    });

    render(<DiaryView repository={repo} />);
    expect(await screen.findByText("350 / 2000 kcal")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Edit Oatmeal" }));
    const dateInput = screen.getByLabelText("Meal date");
    fireEvent.change(dateInput, { target: { value: "2026-06-14" } });
    await user.clear(screen.getByLabelText("Calories (kcal)"));
    await user.type(screen.getByLabelText("Calories (kcal)"), "400");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    // Navigate to destination day 2026-06-14 BEFORE PATCH settles.
    await user.click(screen.getByRole("button", { name: "Previous day" }));
    expect(await screen.findByText("400 / 2000 kcal")).toBeInTheDocument();
    expect(screen.getByText("Oatmeal")).toBeInTheDocument();

    // Now resolve the in-flight PATCH — must NOT filter out Oatmeal from 2026-06-14.
    resolvePatch(movedMeal);
    await waitFor(() => {
      expect(screen.getByText("Oatmeal")).toBeInTheDocument();
      expect(screen.getByText("400 / 2000 kcal")).toBeInTheDocument();
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("edits a meal entry date to move it out of the current Diary Day", async () => {
    const user = userEvent.setup();
    const initialMeal = makeMeal({ id: "m-1", name: "Oatmeal", kcal: 350, mealSlot: "breakfast" });

    const repo = createStubRepository({
      getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async (date?: string) =>
        date === "2026-06-14"
          ? makeSnapshot("2026-06-14", [
              makeMeal({
                id: "m-1",
                entryDate: "2026-06-14",
                name: "Oatmeal",
                kcal: 400,
                mealSlot: null,
              }),
            ])
          : makeSnapshot("2026-06-15", [initialMeal]),
      ),
      updateMeal: vi.fn<DataRepository["updateMeal"]>(async (id, input) => ({
        ...initialMeal,
        id,
        ...input,
      })),
    });

    render(<DiaryView repository={repo} />);
    await screen.findByText("350 / 2000 kcal");

    await user.click(screen.getByRole("button", { name: "Edit Oatmeal" }));
    await user.selectOptions(screen.getByLabelText("Meal slot"), "");
    const dateInput = screen.getByLabelText("Meal date");
    await user.clear(dateInput);
    await user.type(dateInput, "2026-06-14");
    await user.clear(screen.getByLabelText("Calories (kcal)"));
    await user.type(screen.getByLabelText("Calories (kcal)"), "400");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByText("0 / 2000 kcal")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/Moved meal to 2026-06-14/i);
  });

  it("recovers from load failure with Retry and calls onUnauthorized on 401", async () => {
    const user = userEvent.setup();
    const onUnauthorized = vi.fn<() => void>();
    const getDailySnapshot = vi
      .fn<DataRepository["getDailySnapshot"]>()
      .mockRejectedValueOnce(new TypeError("Offline"))
      .mockResolvedValueOnce(makeSnapshot("2026-06-15"))
      .mockRejectedValueOnce(new ApiError("Unauthorized", 401));

    const repo = createStubRepository({ getDailySnapshot });
    render(<DiaryView repository={repo} onUnauthorized={onUnauthorized} />);

    expect(await screen.findByRole("alert")).toHaveTextContent(/Unable to load Diary Day/i);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("0 / 2000 kcal")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Previous day" }));
    await waitFor(() => {
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
    });
  });

  it("renders Hydration progress bar (including >100% non-error water style) and handles disabled goal (0 ml) without division by zero", async () => {
    const repoWithTarget = createStubRepository({
      getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async () =>
        makeSnapshot("2026-06-15", [], { dailyWaterTargetMl: 2000 }, [
          makeHydration({ id: "h-1", amountMl: 1500 }),
          makeHydration({
            id: "h-2",
            amountMl: 750,
            loggedAt: "2026-06-15T12:00:00.000Z",
          }),
        ]),
      ),
    });

    const { unmount } = render(<DiaryView repository={repoWithTarget} />);
    expect(await screen.findByText("2250 / 2000 ml")).toBeInTheDocument();
    expect(screen.getByText("113%")).toBeInTheDocument();
    expect(screen.getByText("250 ml above target")).toBeInTheDocument();
    const progress = screen.getByRole("progressbar", { name: "Daily hydration progress" });
    expect(progress).toHaveClass("m3-progress-water");
    expect(progress).not.toHaveClass("m3-progress-over");
    unmount();

    const repoDisabledGoal = createStubRepository({
      getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async () =>
        makeSnapshot("2026-06-15", [], { dailyWaterTargetMl: 0 }, [
          makeHydration({ id: "h-3", amountMl: 500 }),
        ]),
      ),
    });

    render(<DiaryView repository={repoDisabledGoal} />);
    expect(await screen.findByText("500 ml logged")).toBeInTheDocument();
    expect(screen.getByText("No daily target")).toBeInTheDocument();
    expect(screen.getByText(/Hydration goal disabled in Settings/i)).toBeInTheDocument();
    expect(
      screen.queryByRole("progressbar", { name: "Daily hydration progress" }),
    ).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/NaN|Infinity/);
  });

  it("supports quick-add (+250/+500 ml) with in-flight lock, distinct UUIDs, Retry preserving failed UUID & entryDate, and role=status announcement", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    let resolveFirst!: (entry: HydrationEntry) => void;
    let callCount = 0;

    const createHydration = vi.fn<DataRepository["createHydration"]>((input) => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise<HydrationEntry>((resolve) => {
          resolveFirst = resolve;
        });
      }
      if (callCount === 2) {
        return Promise.reject(new TypeError("Offline"));
      }
      return Promise.resolve(
        makeHydration({
          id: `hyd-${callCount}`,
          clientRequestId: input.clientRequestId,
          entryDate: input.entryDate,
          amountMl: input.amountMl,
          source: input.source ?? "quick_add",
          loggedAt: "2026-06-15T10:00:00.000Z",
        }),
      );
    });

    const repo = createStubRepository({
      getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async (date?: string) =>
        makeSnapshot(date ?? "2026-06-15", [], { dailyWaterTargetMl: 2000 }),
      ),
      createHydration,
    });

    render(<DiaryView repository={repo} />);
    await screen.findByText("0 / 2000 ml");

    const add250Btn = screen.getByRole("button", { name: "+250 ml" });
    const add500Btn = screen.getByRole("button", { name: "+500 ml" });

    // First quick-add locks both buttons while in flight.
    await user.click(add250Btn);
    expect(add250Btn).toBeDisabled();
    expect(add500Btn).toBeDisabled();
    expect(createHydration).toHaveBeenCalledTimes(1);
    const firstKey = createHydration.mock.calls[0]?.[0].clientRequestId;
    expect(createHydration.mock.calls[0]?.[0]).toMatchObject({
      entryDate: "2026-06-15",
      amountMl: 250,
      source: "quick_add",
    });

    resolveFirst(
      makeHydration({
        id: "hyd-1",
        clientRequestId: firstKey,
        entryDate: "2026-06-15",
        amountMl: 250,
        source: "quick_add",
      }),
    );

    expect(await screen.findByText("250 / 2000 ml")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Added 250 ml.");
    expect(add250Btn).toBeEnabled();
    expect(add500Btn).toBeEnabled();

    // Second quick-add uses a distinct UUID and fails -> preserves exact UUID & entryDate for Retry.
    await user.click(add500Btn);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Unable to add 500 ml/i);
    const failedPayload = createHydration.mock.calls[1]?.[0];
    expect(failedPayload?.clientRequestId).not.toBe(firstKey);
    expect(failedPayload?.amountMl).toBe(500);

    await user.click(screen.getByRole("button", { name: "Retry +500 ml" }));
    expect(await screen.findByText("750 / 2000 ml")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Added 500 ml.");
    const retryPayload = createHydration.mock.calls[2]?.[0];
    expect(retryPayload?.clientRequestId).toBe(failedPayload?.clientRequestId);
    expect(retryPayload?.entryDate).toBe("2026-06-15");
    expect(retryPayload?.amountMl).toBe(500);

    // Zero AI or direct fetch calls.
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("keeps quick-add lock across rapid date switches and prevents stale mutation responses from corrupting another day", async () => {
    const user = userEvent.setup();
    let resolveQuickAdd!: (entry: HydrationEntry) => void;
    const createHydration = vi.fn<DataRepository["createHydration"]>(
      () =>
        new Promise<HydrationEntry>((resolve) => {
          resolveQuickAdd = resolve;
        }),
    );

    const repo = createStubRepository({
      getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async (date?: string) =>
        makeSnapshot(date ?? "2026-06-15", [], { dailyWaterTargetMl: 2000 }),
      ),
      createHydration,
    });

    render(<DiaryView repository={repo} />);
    await screen.findByText("0 / 2000 ml");

    await user.click(screen.getByRole("button", { name: "+250 ml" }));
    expect(screen.getByRole("button", { name: "Adding 250 ml..." })).toBeDisabled();
    expect(screen.getByRole("button", { name: "+500 ml" })).toBeDisabled();

    // Rapidly navigate away while quick-add is still pending.
    await user.click(screen.getByRole("button", { name: "Previous day" }));
    await screen.findByLabelText("Diary date");
    await waitFor(() => {
      expect(screen.getByLabelText("Diary date")).toHaveValue("2026-06-14");
    });

    // Lock must STILL be active on the new date while Day A's request is in flight,
    // without misleadingly labeling Day B as "Adding 250 ml...".
    expect(screen.getByRole("button", { name: "+250 ml" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "+500 ml" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Adding 250 ml..." })).not.toBeInTheDocument();

    // Resolving the stale 2026-06-15 quick-add must NOT mutate 2026-06-14 totals or status banner.
    resolveQuickAdd(
      makeHydration({
        id: "stale-hyd",
        entryDate: "2026-06-15",
        amountMl: 250,
        source: "quick_add",
      }),
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "+250 ml" })).toBeEnabled();
    });
    expect(screen.getByText("0 / 2000 ml")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("validates custom ml strictly, preserves UUID on retry, rotates on edit, and handles cross-date custom create", async () => {
    const user = userEvent.setup();
    const createHydration = vi
      .fn<DataRepository["createHydration"]>()
      .mockRejectedValueOnce(new TypeError("Offline"))
      .mockRejectedValueOnce(new TypeError("Still offline"))
      .mockImplementationOnce(async (input) =>
        makeHydration({
          id: "custom-1",
          clientRequestId: input.clientRequestId,
          entryDate: input.entryDate,
          amountMl: input.amountMl,
          source: input.source ?? "manual",
        }),
      );

    const repo = createStubRepository({
      getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async () =>
        makeSnapshot("2026-06-15", [], { dailyWaterTargetMl: 2000 }),
      ),
      createHydration,
    });

    render(<DiaryView repository={repo} />);
    await screen.findByText("0 / 2000 ml");

    await user.click(screen.getByRole("button", { name: "Custom amount" }));
    const amountInput = screen.getByLabelText("Amount (ml)");
    const saveBtn = screen.getByRole("button", { name: "Save hydration" });

    // Empty, zero, negative, decimal, >10000 rejected client-side.
    for (const invalid of ["", "0", "-50", "250.5", "10001"]) {
      await user.clear(amountInput);
      if (invalid) {
        await user.type(amountInput, invalid);
      }
      await user.click(saveBtn);
      expect(screen.getByRole("alert")).toBeInTheDocument();
      expect(createHydration).not.toHaveBeenCalled();
    }

    await user.clear(amountInput);
    await user.type(amountInput, "350");
    await user.click(saveBtn);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Unable to save hydration/i);
    const failedKey = createHydration.mock.calls[0]?.[0].clientRequestId;

    // Clicking Retry without editing fields must preserve the exact clientRequestId, amount, and date.
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Unable to save hydration/i);
    expect(createHydration.mock.calls[1]?.[0]).toMatchObject({
      clientRequestId: failedKey,
      entryDate: "2026-06-15",
      amountMl: 350,
      source: "manual",
    });

    // Modifying date rotates idempotency key and logs to 2026-06-14 (cross-date).
    const dateInput = screen.getByLabelText("Hydration date");
    await user.clear(dateInput);
    await user.type(dateInput, "2026-06-14");
    await user.click(screen.getByRole("button", { name: "Save hydration" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Saved 350 ml to 2026-06-14.");
    expect(screen.getByRole("button", { name: "View 2026-06-14" })).toBeInTheDocument();
    expect(screen.getByText("0 / 2000 ml")).toBeInTheDocument();
    expect(createHydration.mock.calls[2]?.[0]).toMatchObject({
      entryDate: "2026-06-14",
      amountMl: 350,
      source: "manual",
    });
    expect(createHydration.mock.calls[2]?.[0].clientRequestId).not.toBe(failedKey);
  });

  it("expands collapsible list with readable source chips & unique accessible labels, edits preserving loggedAt, moves across dates, and deletes last entry resetting collapse", async () => {
    const user = userEvent.setup();
    const h1 = makeHydration({
      id: "h-1",
      amountMl: 250,
      source: "quick_add",
      loggedAt: "2026-06-15T08:30:00.000Z",
    });
    const h2 = makeHydration({
      id: "h-2",
      amountMl: 250,
      source: "quick_add",
      loggedAt: "2026-06-15T08:30:00.000Z",
    });
    const h3 = makeHydration({
      id: "h-3",
      amountMl: 300,
      source: "manual",
      loggedAt: "2026-06-15T11:00:00.000Z",
    });
    const h4 = makeHydration({
      id: "h-4",
      amountMl: 400,
      source: "estimated",
      loggedAt: "2026-06-15T13:00:00.000Z",
    });

    const updateHydration = vi.fn<DataRepository["updateHydration"]>(async (id, input) => ({
      ...(id === "h-1" ? h1 : id === "h-2" ? h2 : id === "h-3" ? h3 : h4),
      ...input,
      id,
      updatedAt: "2026-06-15T14:00:00.000Z",
    }));
    const deleteHydration = vi.fn<DataRepository["deleteHydration"]>(async () => undefined);

    const repo = createStubRepository({
      getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async () =>
        makeSnapshot("2026-06-15", [], { dailyWaterTargetMl: 2000, timezone: "UTC" }, [
          h1,
          h2,
          h3,
          h4,
        ]),
      ),
      updateHydration,
      deleteHydration,
    });

    render(<DiaryView repository={repo} />);
    expect(await screen.findByText("1200 / 2000 ml")).toBeInTheDocument();

    // Collapsed by default when N > 0.
    const toggleBtn = screen.getByRole("button", { name: "Show entries (4)" });
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    await user.click(toggleBtn);
    expect(screen.getByRole("button", { name: "Hide entries (4)" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    const hydrationSection = screen.getByRole("region", { name: "Hydration" });
    expect(within(hydrationSection).getAllByText("Quick add")).toHaveLength(2);
    expect(within(hydrationSection).getByText("Estimated")).toBeInTheDocument();
    expect(within(hydrationSection).queryByText("quick_add")).not.toBeInTheDocument();
    expect(within(hydrationSection).queryByText("manual")).not.toBeInTheDocument();

    // Unique disambiguated accessible labels for duplicate +250 ml entries.
    const editFirst = screen.getByRole("button", {
      name: "Edit 250 ml entry logged at 08:30 (#1)",
    });
    expect(
      screen.getByRole("button", { name: "Edit 250 ml entry logged at 08:30 (#2)" }),
    ).toBeInTheDocument();

    // Inline edit sends amountMl + entryDate only (never loggedAt).
    await user.click(editFirst);
    const editAmount = screen.getByLabelText("Amount (ml)");
    await user.clear(editAmount);
    await user.type(editAmount, "500");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByText("1450 / 2000 ml")).toBeInTheDocument();
    expect(updateHydration).toHaveBeenCalledWith("h-1", {
      amountMl: 500,
      entryDate: "2026-06-15",
    });
    expect(updateHydration.mock.calls[0]?.[1]).not.toHaveProperty("loggedAt");

    // Cross-date move removes entry and updates total.
    await user.click(
      screen.getByRole("button", { name: "Edit 400 ml entry logged at 13:00 (#4)" }),
    );
    const editDate = screen.getByLabelText("Hydration date");
    await user.clear(editDate);
    await user.type(editDate, "2026-06-16");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByText("1050 / 2000 ml")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Moved hydration entry to 2026-06-16.");

    // Delete remaining entries down to 0 and confirm collapse resets cleanly.
    for (const label of [
      "Delete 500 ml entry logged at 08:30 (#1)",
      "Delete 250 ml entry logged at 08:30 (#1)",
      "Delete 300 ml entry logged at 11:00 (#1)",
    ]) {
      await user.click(screen.getByRole("button", { name: label }));
      await user.click(screen.getByRole("button", { name: "Confirm delete" }));
    }

    expect(await screen.findByText("0 / 2000 ml")).toBeInTheDocument();
    expect(screen.getByText("No Hydration Entries logged for 2026-06-15.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Hide entries/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Show entries/i })).not.toBeInTheDocument();
  });

  it("forwards mid-session 401 on hydration create, edit, and delete to onUnauthorized", async () => {
    const user = userEvent.setup();
    const onUnauthorized = vi.fn<() => void>();
    const repo = createStubRepository({
      getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async () =>
        makeSnapshot("2026-06-15", [], { dailyWaterTargetMl: 2000, timezone: "UTC" }, [
          makeHydration({ id: "h-401", amountMl: 250, loggedAt: "2026-06-15T08:30:00.000Z" }),
        ]),
      ),
      createHydration: vi
        .fn<DataRepository["createHydration"]>()
        .mockRejectedValueOnce(new ApiError("Unauthorized", 401)),
      updateHydration: vi
        .fn<DataRepository["updateHydration"]>()
        .mockRejectedValueOnce(new ApiError("Unauthorized", 401)),
      deleteHydration: vi
        .fn<DataRepository["deleteHydration"]>()
        .mockRejectedValueOnce(new ApiError("Unauthorized", 401)),
    });

    render(<DiaryView repository={repo} onUnauthorized={onUnauthorized} />);
    await screen.findByText("250 / 2000 ml");

    await user.click(screen.getByRole("button", { name: "+250 ml" }));
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole("button", { name: "Show entries (1)" }));
    await user.click(
      screen.getByRole("button", { name: "Edit 250 ml entry logged at 08:30 (#1)" }),
    );
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(2));

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(
      screen.getByRole("button", { name: "Delete 250 ml entry logged at 08:30 (#1)" }),
    );
    await user.click(screen.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(3));
  });

  it("displays portion chip, supports one-shot initialDate consumption, and promotes Meal Entries via Save as Saved Food (201/409/401)", async () => {
    const user = userEvent.setup();
    const onConsumeInitialDate = vi.fn<() => void>();
    const onUnauthorized = vi.fn<() => void>();

    const linkedMeal = makeMeal({
      id: "m-linked",
      name: "Large Egg",
      kcal: 157,
      proteinG: 13.9,
      carbsG: 0.8,
      fatG: 10.5,
      source: "saved_food",
      savedFoodId: "sf-egg",
      loggedAmount: 110,
      loggedUnit: "g",
    });
    const manualMeal = makeMeal({
      id: "m-manual",
      name: "Homemade Pasta",
      kcal: 520,
      proteinG: 20,
      carbsG: 80,
      fatG: 12,
      source: "user",
      loggedAmount: null,
      loggedUnit: null,
    });

    const createSavedFood = vi
      .fn<DataRepository["createSavedFood"]>()
      .mockRejectedValueOnce(
        new ApiError("A Saved Food with this name already exists.", 409, undefined, {
          name: "A Saved Food with this name already exists.",
        }),
      )
      .mockResolvedValueOnce({
        id: "sf-pasta",
        name: "Homemade Pasta v2",
        normalizedName: "homemade pasta v2",
        referenceAmount: 1,
        referenceUnit: "serving",
        defaultServingAmount: null,
        defaultServingLabel: null,
        kcal: 520,
        proteinG: 20,
        carbsG: 80,
        fatG: 12,
        createdAt: "2026-06-14T12:00:00.000Z",
        updatedAt: "2026-06-14T12:00:00.000Z",
      })
      .mockRejectedValueOnce(new ApiError("Unauthorized", 401));

    const repo = createStubRepository({
      getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async (date) =>
        makeSnapshot(date ?? "2026-06-14", [linkedMeal, manualMeal]),
      ),
      createSavedFood,
    });

    render(
      <DiaryView
        repository={repo}
        initialDate="2026-06-14"
        onConsumeInitialDate={onConsumeInitialDate}
        onUnauthorized={onUnauthorized}
      />,
    );

    expect(await screen.findByText("110 g")).toBeInTheDocument();
    expect(screen.getByText("Saved Food")).toBeInTheDocument();
    expect(onConsumeInitialDate).toHaveBeenCalledTimes(1);

    // Promote manual meal (defaults to 1 serving).
    await user.click(screen.getByRole("button", { name: "Save Homemade Pasta as Saved Food" }));
    expect(screen.getByLabelText("Reference amount")).toHaveValue("1");
    expect(screen.getByLabelText("Reference unit")).toHaveValue("serving");

    await user.click(screen.getByRole("button", { name: "Save to library" }));
    expect(
      (await screen.findAllByText(/A Saved Food with this name already exists/i)).length,
    ).toBeGreaterThanOrEqual(1);

    await user.clear(screen.getByLabelText("Food name"));
    await user.type(screen.getByLabelText("Food name"), "Homemade Pasta v2");
    await user.click(screen.getByRole("button", { name: "Save to library" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      /Saved "Homemade Pasta v2" to Saved Foods/i,
    );
    // Historical Meal Entry remains untouched.
    expect(screen.getByText("Homemade Pasta")).toBeInTheDocument();

    // Promote linked meal (pre-fills 110 g) and trigger 401 forwarding.
    await user.click(screen.getByRole("button", { name: "Save Large Egg as Saved Food" }));
    expect(screen.getByLabelText("Reference amount")).toHaveValue("110");
    expect(screen.getByLabelText("Reference unit")).toHaveValue("g");
    await user.click(screen.getByRole("button", { name: "Save to library" }));
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
  });

  it("opens MealForm directly without calling estimateMeal in manual mode (Amendment #6)", async () => {
    const user = userEvent.setup();
    const estimateMeal = vi.fn<DataRepository["estimateMeal"]>();
    const repo = createStubRepository({
      getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async () =>
        makeSnapshot("2026-06-15", [], { defaultEstimationMode: "manual" }),
      ),
      estimateMeal,
    });

    render(<DiaryView repository={repo} />);
    const input = await screen.findByLabelText(/Quick log \(text/i);
    await user.type(input, "Homemade soup");
    await user.click(screen.getByRole("button", { name: "Add manually" }));

    expect(estimateMeal).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Meal name")).toHaveValue("Homemade soup");
  });

  it("supports Preview & Confirm editing, live 4-4-9 warning, exclusion, and persisting meals + hydration", async () => {
    const user = userEvent.setup();
    const createMeal = vi.fn<DataRepository["createMeal"]>(async (input) =>
      makeMeal({
        id: `meal-${input.name}`,
        clientRequestId: input.clientRequestId,
        entryDate: input.entryDate,
        mealSlot: input.mealSlot ?? null,
        name: input.name,
        kcal: input.kcal,
        proteinG: input.proteinG,
        carbsG: input.carbsG,
        fatG: input.fatG,
        source: input.source ?? "estimated",
        assumption: input.assumption ?? null,
        rawInput: input.rawInput ?? null,
        savedFoodId: input.savedFoodId ?? null,
        loggedAmount: input.loggedAmount ?? null,
        loggedUnit: input.loggedUnit ?? null,
      }),
    );
    const createHydration = vi.fn<DataRepository["createHydration"]>(async (input) =>
      makeHydration({
        id: "hyd-est-1",
        clientRequestId: input.clientRequestId,
        entryDate: input.entryDate,
        amountMl: input.amountMl,
        source: input.source ?? "estimated",
      }),
    );
    const estimateMeal = vi.fn<DataRepository["estimateMeal"]>(async () => ({
      items: [
        {
          name: "Rolled Oats",
          kcal: 389,
          proteinG: 16.9,
          carbsG: 66.3,
          fatG: 6.9,
          source: "saved_food" as const,
          mealSlot: "breakfast" as const,
          confidence: "high" as const,
          assumption: "100 g dry oats",
          savedFoodId: "sf-oats",
          loggedAmount: 100,
          loggedUnit: "g" as const,
          macroConsistency: {
            expectedKcal: 395,
            deltaKcal: 6,
            discrepancyRatio: 0.015,
            hasWarning: false,
          },
        },
        {
          name: "Skipped Cookie",
          kcal: 200,
          proteinG: 2,
          carbsG: 25,
          fatG: 10,
          source: "estimated" as const,
          mealSlot: "snack" as const,
          confidence: "low" as const,
          assumption: "Small cookie",
          savedFoodId: null,
          loggedAmount: null,
          loggedUnit: null,
          macroConsistency: {
            expectedKcal: 198,
            deltaKcal: 2,
            discrepancyRatio: 0.01,
            hasWarning: false,
          },
        },
      ],
      waterMl: 400,
      providerId: "gemini",
      inferredMealSlot: "breakfast" as const,
      rawInput: "oats, cookie, and 400ml water",
      fallbackSuggested: false,
    }));

    const repo = createStubRepository({ estimateMeal, createMeal, createHydration });
    render(<DiaryView repository={repo} />);

    const input = await screen.findByLabelText(/Quick log \(text/i);
    await user.type(input, "oats, cookie, and 400ml water");
    await user.click(screen.getByRole("button", { name: "Estimate" }));

    const preview = await screen.findByRole("form", { name: /Estimation preview and confirm/i });
    expect(createMeal).not.toHaveBeenCalled();
    expect(createHydration).not.toHaveBeenCalled();

    // Exclude item 2
    await user.click(within(preview).getByLabelText("Include item 2"));

    // Edit item 1 kcal to trigger live 4-4-9 warning while keeping source="saved_food" (D7-a)
    const kcalInputs = within(preview).getAllByLabelText("Calories (kcal)");
    await user.clear(kcalInputs[0]!);
    await user.type(kcalInputs[0]!, "700");
    expect(await within(preview).findByText(/Macro Consistency Warning/i)).toBeInTheDocument();

    // Confirm & Save persists only included item + estimated hydration
    await user.click(within(preview).getByRole("button", { name: /Confirm & Save \(2\)/i }));
    await waitFor(() => expect(createMeal).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(createHydration).toHaveBeenCalledTimes(1));

    expect(createMeal.mock.calls[0]?.[0]).toMatchObject({
      name: "Rolled Oats",
      kcal: 700,
      source: "saved_food",
      savedFoodId: "sf-oats",
      loggedAmount: 100,
      loggedUnit: "g",
      rawInput: "oats, cookie, and 400ml water",
    });
    expect(createHydration.mock.calls[0]?.[0]).toMatchObject({
      amountMl: 400,
      source: "estimated",
    });
  });

  it("shows explicit empty notice with one-click Add manually when estimation extracts nothing (Amendment #4)", async () => {
    const user = userEvent.setup();
    const estimateMeal = vi.fn<DataRepository["estimateMeal"]>(async () => ({
      items: [],
      waterMl: 0,
      providerId: "gemini",
      inferredMealSlot: null,
      rawInput: "just vibes",
      fallbackSuggested: false,
    }));
    const repo = createStubRepository({ estimateMeal });
    render(<DiaryView repository={repo} />);

    await user.type(await screen.findByLabelText(/Quick log \(text/i), "just vibes");
    await user.click(screen.getByRole("button", { name: "Estimate" }));

    expect(
      await screen.findByText(/No meal or hydration items could be extracted/i),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add manually" }));
    expect(screen.getByLabelText("Meal name")).toHaveValue("just vibes");
  });

  it("falls back to manual form preserving >200 char raw text on 429 error (D8-a)", async () => {
    const user = userEvent.setup();
    const longPrompt = "A".repeat(250);
    const estimateMeal = vi.fn<DataRepository["estimateMeal"]>(async () => {
      throw new ApiError("Quota exceeded", 429, 30, undefined, "rate_limited");
    });
    const repo = createStubRepository({ estimateMeal });
    render(<DiaryView repository={repo} />);

    const quickInput = await screen.findByLabelText(/Quick log \(text/i);
    fireEvent.change(quickInput, { target: { value: longPrompt } });
    await user.click(screen.getByRole("button", { name: "Estimate" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/Retry in 30s/i);
    expect(screen.getByLabelText(/Quick log \(text/i)).toHaveValue(longPrompt);
    expect(screen.getByLabelText("Meal name")).toHaveValue(longPrompt.slice(0, 200));
    expect(screen.getByLabelText(/Note \/ assumption/i)).toHaveValue(longPrompt);
  });

  it("handles partial failure retry with stable clientRequestId and inline unlink for deleted Saved Food (Amendment #5)", async () => {
    const user = userEvent.setup();
    const createMeal = vi
      .fn<DataRepository["createMeal"]>()
      // First Confirm: item 1 succeeds, item 2 fails with 400 savedFoodId
      .mockResolvedValueOnce(
        makeMeal({ id: "m-ok", name: "Item One", kcal: 200, source: "estimated" }),
      )
      .mockRejectedValueOnce(
        new ApiError("Selected Saved Food no longer exists.", 400, undefined, {
          savedFoodId: "Selected Saved Food no longer exists.",
        }),
      )
      // Inline unlink retry: transient 503 first, then 200 OK with identical clientRequestId
      .mockRejectedValueOnce(new ApiError("Temporary failure", 503))
      .mockResolvedValueOnce(
        makeMeal({ id: "m-unlinked", name: "Deleted Template", kcal: 300, source: "estimated" }),
      );

    const estimateMeal = vi.fn<DataRepository["estimateMeal"]>(async () => ({
      items: [
        {
          name: "Item One",
          kcal: 200,
          proteinG: 10,
          carbsG: 20,
          fatG: 8,
          source: "estimated" as const,
          mealSlot: "lunch" as const,
          confidence: "high" as const,
          assumption: null,
          savedFoodId: null,
          loggedAmount: null,
          loggedUnit: null,
          macroConsistency: {
            expectedKcal: 192,
            deltaKcal: 8,
            discrepancyRatio: 0.04,
            hasWarning: false,
          },
        },
        {
          name: "Deleted Template",
          kcal: 300,
          proteinG: 20,
          carbsG: 30,
          fatG: 10,
          source: "saved_food" as const,
          mealSlot: "lunch" as const,
          confidence: "high" as const,
          assumption: "1 serving",
          savedFoodId: "sf-gone",
          loggedAmount: 1,
          loggedUnit: "serving" as const,
          macroConsistency: {
            expectedKcal: 290,
            deltaKcal: 10,
            discrepancyRatio: 0.03,
            hasWarning: false,
          },
        },
      ],
      waterMl: 0,
      providerId: "gemini",
      inferredMealSlot: "lunch" as const,
      rawInput: "item one and deleted template",
      fallbackSuggested: false,
    }));

    const repo = createStubRepository({ estimateMeal, createMeal });
    render(<DiaryView repository={repo} />);

    await user.type(
      await screen.findByLabelText(/Quick log \(text/i),
      "item one and deleted template",
    );
    await user.click(screen.getByRole("button", { name: "Estimate" }));
    await user.click(await screen.findByRole("button", { name: /Confirm & Save \(2\)/i }));

    // Item One saved; Deleted Template shows inline unlink button
    expect(
      await screen.findByRole("button", { name: /Unlink & retry as estimated/i }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Unlink & retry as estimated/i }));

    // Wait for transient 503 failure, then retry with the EXACT same clientRequestId
    await waitFor(() => expect(createMeal).toHaveBeenCalledTimes(3));
    const unlinkedKey = createMeal.mock.calls[2]?.[0].clientRequestId;
    expect(createMeal.mock.calls[2]?.[0]).toMatchObject({
      source: "estimated",
      savedFoodId: null,
      loggedAmount: null,
      loggedUnit: null,
    });

    await user.click(screen.getByRole("button", { name: /Confirm & Save \(1\)/i }));
    await waitFor(() => expect(createMeal).toHaveBeenCalledTimes(4));
    expect(createMeal.mock.calls[3]?.[0].clientRequestId).toBe(unlinkedKey);
  });

  it("clears preview and aborts in-flight estimate on Diary Day switch, and forwards 401 (Amendment #5)", async () => {
    const user = userEvent.setup();
    const onUnauthorized = vi.fn<() => void>();
    let capturedSignal: AbortSignal | undefined;
    const estimateMeal = vi
      .fn<DataRepository["estimateMeal"]>()
      .mockImplementationOnce(async (_input, signal) => {
        capturedSignal = signal;
        return new Promise(() => undefined);
      })
      .mockRejectedValueOnce(new ApiError("Unauthorized", 401));

    const repo = createStubRepository({ estimateMeal });
    render(<DiaryView repository={repo} onUnauthorized={onUnauthorized} />);

    await user.type(await screen.findByLabelText(/Quick log \(text/i), "toast");
    await user.click(screen.getByRole("button", { name: "Estimate" }));
    await waitFor(() => expect(capturedSignal).toBeDefined());

    // Switch day -> aborts in-flight estimate
    await user.click(screen.getByRole("button", { name: "Previous day" }));
    expect(capturedSignal?.aborted).toBe(true);

    // Next estimate returns 401 -> forwards to onUnauthorized()
    await user.click(await screen.findByRole("button", { name: "Estimate" }));
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
  });

  it("clears an open unconfirmed preview on Diary Day switch and forwards 401 during Confirm createMeal/createHydration (Minor #8)", async () => {
    const user = userEvent.setup();
    const onUnauthorized = vi.fn<() => void>();
    const draftResponse = {
      items: [
        {
          name: "Banana",
          kcal: 105,
          proteinG: 1.3,
          carbsG: 27,
          fatG: 0.4,
          source: "estimated" as const,
          mealSlot: "snack" as const,
          confidence: "high" as const,
          assumption: "One medium banana",
          savedFoodId: null,
          loggedAmount: null,
          loggedUnit: null,
          macroConsistency: {
            expectedKcal: 117,
            deltaKcal: 12,
            discrepancyRatio: 0.114,
            hasWarning: false,
          },
        },
      ],
      waterMl: 250,
      providerId: "gemini",
      inferredMealSlot: "snack" as const,
      rawInput: "banana and water",
      fallbackSuggested: false,
    };

    const estimateMeal = vi.fn<DataRepository["estimateMeal"]>(async () => draftResponse);
    const createMeal = vi
      .fn<DataRepository["createMeal"]>()
      .mockRejectedValueOnce(new ApiError("Unauthorized", 401))
      .mockResolvedValueOnce(makeMeal({ id: "m-ban", name: "Banana", kcal: 105 }));
    const createHydration = vi
      .fn<DataRepository["createHydration"]>()
      .mockRejectedValueOnce(new ApiError("Unauthorized", 401));

    const repo = createStubRepository({ estimateMeal, createMeal, createHydration });
    render(<DiaryView repository={repo} onUnauthorized={onUnauthorized} />);

    // Open preview -> switch day -> preview MUST clear
    await user.type(await screen.findByLabelText(/Quick log \(text/i), "banana and water");
    await user.click(screen.getByRole("button", { name: "Estimate" }));
    expect(
      await screen.findByRole("form", { name: /Estimation preview and confirm/i }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Previous day" }));
    expect(
      screen.queryByRole("form", { name: /Estimation preview and confirm/i }),
    ).not.toBeInTheDocument();

    // Open preview -> Confirm hits 401 on createMeal
    await user.click(await screen.findByRole("button", { name: "Estimate" }));
    await user.click(await screen.findByRole("button", { name: /Confirm & Save \(2\)/i }));
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));

    // Confirm succeeds on createMeal, then hits 401 on createHydration (fresh Estimate cycle)
    await user.click(screen.getByRole("button", { name: "Estimate" }));
    await user.click(await screen.findByRole("button", { name: /Confirm & Save \(2\)/i }));
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(2));
  });

  it("surfaces Demo error.message for 503 missing_api_key and 502 invalid_api_key with Open Settings button, and 503 upstream_unavailable without Open Settings", async () => {
    const user = userEvent.setup();
    const onOpenSettings = vi.fn<() => void>();
    const missingMessage =
      "Live AI estimation in Demo Sandbox requires your own temporary Gemini API key.";
    const invalidKeyMessage =
      "Your Gemini API key was rejected (HTTP 403). Check or replace it in Settings.";
    const networkMessage =
      "Unable to reach the Google Gemini API directly from your browser. Check your network connection or CORS restrictions.";

    const estimateMeal = vi
      .fn<DataRepository["estimateMeal"]>()
      .mockRejectedValueOnce(
        new ApiError(missingMessage, 503, undefined, undefined, "missing_api_key"),
      )
      .mockRejectedValueOnce(
        new ApiError(invalidKeyMessage, 502, undefined, undefined, "invalid_api_key"),
      )
      .mockRejectedValueOnce(
        new ApiError(networkMessage, 503, undefined, undefined, "upstream_unavailable"),
      );

    const repo = createStubRepository({
      mode: "demo",
      estimateMeal,
    });

    render(<DiaryView repository={repo} onOpenSettings={onOpenSettings} />);
    await screen.findByText("0 / 2000 kcal");

    const quickLogInput = screen.getByLabelText("Quick log (text or keyboard dictation)");
    await user.type(quickLogInput, "sourdough toast with avocado");
    await user.click(screen.getByRole("button", { name: "Estimate" }));

    let alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(missingMessage);
    expect(alert).not.toHaveTextContent(/on this server/i);
    expect(quickLogInput).toHaveValue("sourdough toast with avocado");
    expect(screen.getByRole("heading", { name: "Add manual meal" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open Settings" }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    // Rejected API key (502 invalid_api_key) also shows Open Settings button
    await user.click(screen.getByRole("button", { name: "Estimate" }));
    alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(invalidKeyMessage);
    expect(screen.getByRole("button", { name: "Open Settings" })).toBeInTheDocument();

    // Direct browser network/CORS failure (503 upstream_unavailable) does NOT show Open Settings
    await user.click(screen.getByRole("button", { name: "Estimate" }));
    alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(networkMessage);
    expect(screen.queryByRole("button", { name: "Open Settings" })).not.toBeInTheDocument();
  });

  it("clears stale Open Settings CTA on empty validation submit and when switching to manual mode", async () => {
    const user = userEvent.setup();
    const onOpenSettings = vi.fn<() => void>();
    const repo = createStubRepository({
      mode: "demo",
      estimateMeal: vi
        .fn<DataRepository["estimateMeal"]>()
        .mockRejectedValue(
          new ApiError("Missing Demo key.", 503, undefined, undefined, "missing_api_key"),
        ),
    });

    render(<DiaryView repository={repo} onOpenSettings={onOpenSettings} />);
    await screen.findByText("0 / 2000 kcal");

    const quickLogInput = screen.getByLabelText("Quick log (text or keyboard dictation)");
    await user.type(quickLogInput, "omelette");
    await user.click(screen.getByRole("button", { name: "Estimate" }));
    expect(await screen.findByRole("button", { name: "Open Settings" })).toBeInTheDocument();

    // Clearing text and submitting empty must NOT retain the stale Open Settings button
    await user.clear(quickLogInput);
    await user.click(screen.getByRole("button", { name: "Estimate" }));
    const validationAlert = await screen.findByRole("alert");
    expect(validationAlert).toHaveTextContent("Describe what you ate or drank before estimating.");
    expect(screen.queryByRole("button", { name: "Open Settings" })).not.toBeInTheDocument();

    // Trigger missing_api_key again, then switch to manual mode and submit directly
    await user.type(quickLogInput, "toast");
    await user.click(screen.getByRole("button", { name: "Estimate" }));
    expect(await screen.findByRole("button", { name: "Open Settings" })).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Estimation mode"), "manual");
    await user.click(screen.getByRole("button", { name: "Add manually" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open Settings" })).not.toBeInTheDocument();
  });

  it("handles Demo 429, 504, and 502 invalid_output without losing quickLogText and supports Preview & Confirm", async () => {
    const user = userEvent.setup();
    const estimateMeal = vi
      .fn<DataRepository["estimateMeal"]>()
      .mockRejectedValueOnce(new ApiError("quota", 429, 25, undefined, "rate_limited"))
      .mockRejectedValueOnce(new ApiError("slow", 504, undefined, undefined, "timeout"))
      .mockRejectedValueOnce(new ApiError("bad", 502, undefined, undefined, "invalid_output"))
      .mockResolvedValueOnce({
        items: [
          {
            name: "Avocado Toast",
            kcal: 320,
            proteinG: 9,
            carbsG: 30,
            fatG: 18,
            source: "estimated",
            mealSlot: "breakfast",
            confidence: "medium",
            assumption: "1 slice sourdough + half avocado",
            savedFoodId: null,
            loggedAmount: null,
            loggedUnit: null,
            macroConsistency: {
              expectedKcal: 318,
              deltaKcal: 2,
              discrepancyRatio: 0.006,
              hasWarning: false,
            },
          },
        ],
        waterMl: 0,
        providerId: "gemini",
        inferredMealSlot: "breakfast",
        rawInput: "avocado toast",
        fallbackSuggested: false,
      });

    const createMeal = vi.fn<DataRepository["createMeal"]>(async (payload) => ({
      id: "demo-created-1",
      clientRequestId: payload.clientRequestId,
      entryDate: payload.entryDate,
      loggedAt: "2026-12-20T09:00:00.000Z",
      mealSlot: payload.mealSlot ?? null,
      name: payload.name,
      kcal: payload.kcal,
      proteinG: payload.proteinG,
      carbsG: payload.carbsG,
      fatG: payload.fatG,
      source: payload.source ?? "estimated",
      assumption: payload.assumption ?? null,
      rawInput: payload.rawInput ?? null,
      createdAt: "2026-12-20T09:00:00.000Z",
      updatedAt: "2026-12-20T09:00:00.000Z",
      savedFoodId: payload.savedFoodId ?? null,
      loggedAmount: payload.loggedAmount ?? null,
      loggedUnit: payload.loggedUnit ?? null,
    }));

    const repo = createStubRepository({ mode: "demo", estimateMeal, createMeal });
    render(<DiaryView repository={repo} />);
    await screen.findByText("0 / 2000 kcal");

    const input = screen.getByLabelText("Quick log (text or keyboard dictation)");
    await user.type(input, "avocado toast");

    await user.click(screen.getByRole("button", { name: "Estimate" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Retry in 25s/i);
    expect(input).toHaveValue("avocado toast");

    await user.click(screen.getByRole("button", { name: "Estimate" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/timed out/i);
    expect(input).toHaveValue("avocado toast");

    await user.click(screen.getByRole("button", { name: "Estimate" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/unusable response/i);
    expect(input).toHaveValue("avocado toast");

    await user.click(screen.getByRole("button", { name: "Estimate" }));
    expect(await screen.findByText("AI estimate")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Confirm & Save \(1\)/i }));
    expect(await screen.findByText("320 / 2000 kcal")).toBeInTheDocument();
    expect(createMeal).toHaveBeenCalledTimes(1);
  });

  it("opens public food search from Quick Log in manual mode (no AI key), scales safely with overflow guard, and saves via Preview & Confirm", async () => {
    const user = userEvent.setup();
    const estimateMeal = vi.fn<DataRepository["estimateMeal"]>();
    const createMeal = vi.fn<DataRepository["createMeal"]>(async (payload) => ({
      id: "meal-pub-1",
      clientRequestId: payload.clientRequestId,
      entryDate: payload.entryDate,
      loggedAt: "2026-06-15T10:00:00.000Z",
      mealSlot: payload.mealSlot ?? null,
      name: payload.name,
      kcal: payload.kcal,
      proteinG: payload.proteinG,
      carbsG: payload.carbsG,
      fatG: payload.fatG,
      source: payload.source ?? "estimated",
      assumption: payload.assumption ?? null,
      rawInput: payload.rawInput ?? null,
      createdAt: "2026-06-15T10:00:00.000Z",
      updatedAt: "2026-06-15T10:00:00.000Z",
      savedFoodId: payload.savedFoodId ?? null,
      loggedAmount: payload.loggedAmount ?? null,
      loggedUnit: payload.loggedUnit ?? null,
    }));

    const searchPublicFoods = vi.fn<DataRepository["searchPublicFoods"]>(async (input) => ({
      query: input.q,
      items: [
        {
          provider: "open_food_facts",
          externalId: "3017620422003",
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
          incompleteMacros: false,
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
    }));

    const repo = createStubRepository({
      getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async (date?: string) =>
        makeSnapshot(date ?? "2026-06-15", [], {
          defaultEstimationMode: "manual",
          enablePublicDatasets: true,
        }),
      ),
      estimateMeal,
      searchPublicFoods,
      createMeal,
    });

    render(<DiaryView repository={repo} />);
    await screen.findByText("0 / 2000 kcal");

    await user.click(screen.getByRole("button", { name: "Search public database" }));
    const queryInput = screen.getByLabelText("Food name or barcode");
    expect(queryInput.closest("form")).toBeNull();
    await user.type(queryInput, "oats{Enter}");
    expect(await screen.findByText("Rolled Oats")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Use in Preview Rolled Oats" }));
    const amountInput = screen.getByLabelText("Portion amount (g)");
    await user.clear(amountInput);
    await user.type(amountInput, "10000");
    expect(await screen.findByRole("alert")).toHaveTextContent(/exceed the maximum/i);
    expect(screen.getByRole("button", { name: "Open in Preview & Confirm" })).toBeDisabled();

    await user.clear(amountInput);
    await user.type(amountInput, "150");
    await user.click(screen.getByRole("button", { name: "Open in Preview & Confirm" }));

    expect(await screen.findByText("Public database")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Confirm & Save \(1\)/i }));

    await waitFor(() => expect(createMeal).toHaveBeenCalledTimes(1));
    expect(createMeal).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Rolled Oats",
        kcal: Math.round(389 * 1.5),
        source: "estimated",
        savedFoodId: null,
        loggedAmount: 150,
        loggedUnit: "g",
        assumption: "Open Food Facts #3017620422003 (scaled from 100 g to 150 g)",
      }),
    );
    expect(estimateMeal).not.toHaveBeenCalled();
  });

  it("replaces an item inside an already-open EstimationPreview without nested <form> elements", async () => {
    const user = userEvent.setup();
    const estimateMeal = vi.fn<DataRepository["estimateMeal"]>(async () => ({
      items: [
        {
          name: "Mystery Yogurt",
          kcal: 150,
          proteinG: 5,
          carbsG: 15,
          fatG: 7,
          source: "estimated",
          mealSlot: "breakfast",
          confidence: "low",
          assumption: "Rough guess",
          savedFoodId: null,
          loggedAmount: null,
          loggedUnit: null,
          macroConsistency: {
            expectedKcal: 143,
            deltaKcal: 7,
            discrepancyRatio: 7 / 150,
            hasWarning: false,
          },
        },
      ],
      waterMl: 0,
      providerId: "gemini",
      inferredMealSlot: "breakfast",
      rawInput: "yogurt",
      fallbackSuggested: false,
    }));

    const searchPublicFoods = vi.fn<DataRepository["searchPublicFoods"]>(async (input) => ({
      query: input.q,
      items: [
        {
          provider: "usda_fdc",
          externalId: "170886",
          name: "Greek Yogurt, Plain 2%",
          brand: null,
          referenceAmount: 100,
          referenceUnit: "g",
          defaultServingAmount: 170,
          defaultServingLabel: "1 cup",
          kcal: 73,
          proteinG: 10,
          carbsG: 3.6,
          fatG: 2,
          incompleteMacros: false,
          macroConsistency: {
            expectedKcal: 72,
            deltaKcal: 1,
            discrepancyRatio: 1 / 73,
            hasWarning: false,
          },
        },
      ],
      sourcesQueried: ["usda_fdc"],
      warnings: [],
    }));

    const createMeal = vi.fn<DataRepository["createMeal"]>(async (payload) => ({
      id: "meal-rep-1",
      clientRequestId: payload.clientRequestId,
      entryDate: payload.entryDate,
      loggedAt: "2026-06-15T08:30:00.000Z",
      mealSlot: payload.mealSlot ?? null,
      name: payload.name,
      kcal: payload.kcal,
      proteinG: payload.proteinG,
      carbsG: payload.carbsG,
      fatG: payload.fatG,
      source: payload.source ?? "estimated",
      assumption: payload.assumption ?? null,
      rawInput: payload.rawInput ?? null,
      createdAt: "2026-06-15T08:30:00.000Z",
      updatedAt: "2026-06-15T08:30:00.000Z",
      savedFoodId: payload.savedFoodId ?? null,
      loggedAmount: payload.loggedAmount ?? null,
      loggedUnit: payload.loggedUnit ?? null,
    }));

    const repo = createStubRepository({
      getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async (date?: string) =>
        makeSnapshot(date ?? "2026-06-15", [], { enablePublicDatasets: true }),
      ),
      estimateMeal,
      searchPublicFoods,
      createMeal,
    });

    render(<DiaryView repository={repo} />);
    await screen.findByText("0 / 2000 kcal");

    await user.type(screen.getByLabelText("Quick log (text or keyboard dictation)"), "yogurt");
    await user.click(screen.getByRole("button", { name: "Estimate" }));

    const previewForm = await screen.findByRole("form", { name: "Estimation preview and confirm" });
    await user.click(within(previewForm).getByRole("button", { name: "Search public database" }));

    const innerSearch = within(previewForm).getByLabelText("Food name or barcode");
    expect(innerSearch.closest("form")).toBe(previewForm);
    await user.click(within(previewForm).getByRole("button", { name: "Search" }));
    expect(await within(previewForm).findByText("Greek Yogurt, Plain 2%")).toBeInTheDocument();

    await user.click(
      within(previewForm).getByRole("button", { name: "Select Greek Yogurt, Plain 2%" }),
    );
    await user.click(within(previewForm).getByRole("button", { name: "Apply to item" }));

    await user.click(within(previewForm).getByRole("button", { name: /Confirm & Save \(1\)/i }));
    await waitFor(() => expect(createMeal).toHaveBeenCalledTimes(1));
    expect(createMeal).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Greek Yogurt, Plain 2%",
        kcal: Math.round(73 * 1.7),
        source: "estimated",
        savedFoodId: null,
        loggedAmount: 170,
        loggedUnit: "g",
        assumption: "USDA FoodData Central #170886 (scaled from 100 g to 170 g)",
      }),
    );
  });

  it("blocks implicit Enter and direct form submit while per-item public food search or scaler is open", async () => {
    const user = userEvent.setup();
    const estimateMeal = vi.fn<DataRepository["estimateMeal"]>(async () => ({
      items: [
        {
          name: "Mystery Honey",
          kcal: 300,
          proteinG: 0,
          carbsG: 80,
          fatG: 0,
          source: "estimated",
          mealSlot: "breakfast",
          confidence: "low",
          assumption: "Rough guess",
          savedFoodId: null,
          loggedAmount: null,
          loggedUnit: null,
          macroConsistency: {
            expectedKcal: 320,
            deltaKcal: 20,
            discrepancyRatio: 20 / 300,
            hasWarning: false,
          },
        },
      ],
      waterMl: 0,
      providerId: "gemini",
      inferredMealSlot: "breakfast",
      rawInput: "honey",
      fallbackSuggested: false,
    }));

    const searchPublicFoods = vi.fn<DataRepository["searchPublicFoods"]>(async (input) => ({
      query: input.q,
      items: [
        {
          provider: "open_food_facts",
          externalId: "3017620422003",
          name: "Rolled Oats",
          brand: null,
          referenceAmount: 100,
          referenceUnit: "g",
          defaultServingAmount: 50,
          defaultServingLabel: "1/2 cup",
          kcal: 389,
          proteinG: 16.9,
          carbsG: 66.3,
          fatG: 6.9,
          incompleteMacros: false,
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
    }));

    const createMeal = vi.fn<DataRepository["createMeal"]>(async (payload) => ({
      id: "meal-enter-1",
      clientRequestId: payload.clientRequestId,
      entryDate: payload.entryDate,
      loggedAt: "2026-06-15T08:30:00.000Z",
      mealSlot: payload.mealSlot ?? null,
      name: payload.name,
      kcal: payload.kcal,
      proteinG: payload.proteinG,
      carbsG: payload.carbsG,
      fatG: payload.fatG,
      source: payload.source ?? "estimated",
      assumption: payload.assumption ?? null,
      rawInput: payload.rawInput ?? null,
      createdAt: "2026-06-15T08:30:00.000Z",
      updatedAt: "2026-06-15T08:30:00.000Z",
      savedFoodId: payload.savedFoodId ?? null,
      loggedAmount: payload.loggedAmount ?? null,
      loggedUnit: payload.loggedUnit ?? null,
    }));

    const repo = createStubRepository({
      getDailySnapshot: vi.fn<DataRepository["getDailySnapshot"]>(async (date?: string) =>
        makeSnapshot(date ?? "2026-06-15", [], { enablePublicDatasets: true }),
      ),
      estimateMeal,
      searchPublicFoods,
      createMeal,
    });

    render(<DiaryView repository={repo} />);
    await screen.findByText("0 / 2000 kcal");

    await user.type(screen.getByLabelText("Quick log (text or keyboard dictation)"), "honey");
    await user.click(screen.getByRole("button", { name: "Estimate" }));

    const previewForm = await screen.findByRole("form", { name: "Estimation preview and confirm" });
    await user.click(within(previewForm).getByRole("button", { name: "Search public database" }));

    // Confirm & Save must be disabled while the per-item search panel is open.
    const confirmButton = within(previewForm).getByRole("button", {
      name: /Confirm & Save \(1\)/i,
    });
    expect(confirmButton).toBeDisabled();

    // Direct submit event while panel is open must NOT call createMeal.
    fireEvent.submit(previewForm);
    expect(createMeal).not.toHaveBeenCalled();

    // Pressing Enter inside the per-item search input triggers search without submitting preview.
    const innerSearch = within(previewForm).getByLabelText("Food name or barcode");
    await user.clear(innerSearch);
    await user.type(innerSearch, "oat{Enter}");

    await waitFor(() =>
      expect(searchPublicFoods).toHaveBeenCalledWith({ q: "oat" }, expect.any(AbortSignal)),
    );
    expect(await within(previewForm).findByText("Rolled Oats")).toBeInTheDocument();
    expect(createMeal).not.toHaveBeenCalled();
    expect(confirmButton).toBeDisabled();

    // Pressing Enter inside the portion scaler applies the item without submitting preview.
    await user.click(within(previewForm).getByRole("button", { name: "Select Rolled Oats" }));
    const amountInput = within(previewForm).getByLabelText("Portion amount (g)");
    await user.clear(amountInput);
    await user.type(amountInput, "80{Enter}");

    expect(createMeal).not.toHaveBeenCalled();
    expect(confirmButton).toBeEnabled();
    expect(within(previewForm).getByDisplayValue("Rolled Oats")).toBeInTheDocument();

    // Unchecking an included item while its per-item search panel is open clears the panel cleanly.
    await user.click(within(previewForm).getByRole("button", { name: "Search public database" }));
    expect(within(previewForm).getByLabelText("Food name or barcode")).toBeInTheDocument();
    await user.click(within(previewForm).getByLabelText("Include item 1"));
    expect(within(previewForm).queryByLabelText("Food name or barcode")).not.toBeInTheDocument();

    // Re-checking item 1 must NOT restore the previously open search panel.
    await user.click(within(previewForm).getByLabelText("Include item 1"));
    expect(within(previewForm).queryByLabelText("Food name or barcode")).not.toBeInTheDocument();
    expect(confirmButton).toBeEnabled();
  });
});
