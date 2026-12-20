import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { CreateMealRequest, DailySnapshot, MealEntry } from "../../shared/diary.ts";
import { computeDailySummary } from "../../shared/nutrition.ts";
import { DEFAULT_USER_SETTINGS, type UserSettings } from "../../shared/settings.ts";
import { ApiError } from "../data/apiError.ts";
import type { DataRepository } from "../data/repository.ts";
import { DiaryView } from "./DiaryView.tsx";

function makeSnapshot(
  date: string,
  meals: MealEntry[] = [],
  settingsOverrides: Partial<UserSettings> = {},
): DailySnapshot {
  const settings: UserSettings = { ...DEFAULT_USER_SETTINGS, ...settingsOverrides };
  return {
    date,
    meals,
    hydration: [],
    settings,
    summary: computeDailySummary(date, meals, [], settings),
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
});
