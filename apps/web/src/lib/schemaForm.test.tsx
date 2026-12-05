import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SchemaForm } from "../components/SchemaForm";
import { buildParameters, fieldsFromSchema } from "./schemaForm";

/** Shaped like the schemas `GET /tools` publishes (defaults and titles are stripped). */
const ACTIVE_SESSIONS = {
  type: "object",
  additionalProperties: false,
  properties: {
    state: {
      type: "string",
      enum: ["active", "idle", "idle in transaction"],
      description: "Only sessions in this state.",
    },
    min_duration_seconds: { type: "number", minimum: 0, maximum: 604800, description: "Minimum age." },
    limit: { type: "integer", minimum: 1, maximum: 100, description: "Maximum rows to return." },
    schema_name: { type: "string", pattern: "^[A-Za-z_][A-Za-z0-9_$]{0,62}$" },
  },
};

describe("fieldsFromSchema", () => {
  it("derives one field per property with its kind and constraints", () => {
    const fields = fieldsFromSchema(ACTIVE_SESSIONS);
    expect(fields.map((f) => [f.name, f.kind])).toEqual([
      ["state", "enum"],
      ["min_duration_seconds", "number"],
      ["limit", "integer"],
      ["schema_name", "string"],
    ]);
    expect(fields[0]?.options).toEqual(["active", "idle", "idle in transaction"]);
    expect(fields[2]).toMatchObject({ minimum: 1, maximum: 100, required: false });
  });

  it("treats fields as optional unless listed in required", () => {
    const fields = fieldsFromSchema({ ...ACTIVE_SESSIONS, required: ["limit"] });
    expect(fields.filter((f) => f.required).map((f) => f.name)).toEqual(["limit"]);
  });

  it("returns no fields for a tool without parameters or a malformed schema", () => {
    expect(fieldsFromSchema({ type: "object", properties: {}, additionalProperties: false })).toEqual([]);
    expect(fieldsFromSchema(null)).toEqual([]);
    expect(fieldsFromSchema("nope")).toEqual([]);
  });

  it("marks types it cannot edit as unsupported", () => {
    const fields = fieldsFromSchema({ properties: { filter: { type: "object" }, tags: { type: "array" } } });
    expect(fields.map((f) => f.kind)).toEqual(["unsupported", "unsupported"]);
  });
});

describe("buildParameters", () => {
  const fields = fieldsFromSchema(ACTIVE_SESSIONS);

  it("omits blank optional fields so the server applies its own defaults", () => {
    expect(buildParameters(fields, {})).toEqual({ parameters: {}, errors: {} });
    expect(buildParameters(fields, { limit: "  ", state: "" })).toEqual({ parameters: {}, errors: {} });
  });

  it("converts numbers and integers and passes strings and enums through", () => {
    const built = buildParameters(fields, {
      state: "idle in transaction",
      min_duration_seconds: "2.5",
      limit: "10",
      schema_name: "public",
    });
    expect(built.errors).toEqual({});
    expect(built.parameters).toEqual({
      state: "idle in transaction",
      min_duration_seconds: 2.5,
      limit: 10,
      schema_name: "public",
    });
  });

  it("rejects non-numbers, fractional integers and out-of-range values", () => {
    expect(buildParameters(fields, { limit: "ten" }).errors.limit).toBe("Must be a number.");
    expect(buildParameters(fields, { limit: "2.5" }).errors.limit).toBe("Must be a whole number.");
    expect(buildParameters(fields, { limit: "500" }).errors.limit).toBe("Must be between 1 and 100.");
    expect(buildParameters(fields, { min_duration_seconds: "-1" }).errors.min_duration_seconds).toBe(
      "Must be between 0 and 604800.",
    );
  });

  it("rejects values outside the enum and strings that do not match the pattern", () => {
    expect(buildParameters(fields, { state: "sleeping" }).errors.state).toMatch(/^Must be one of/);
    expect(buildParameters(fields, { schema_name: "bad name; drop" }).errors.schema_name).toMatch(/^Must match/);
  });

  it("requires fields listed in required", () => {
    const required = fieldsFromSchema({ ...ACTIVE_SESSIONS, required: ["limit"] });
    expect(buildParameters(required, {}).errors).toEqual({ limit: "Required." });
  });
});

describe("SchemaForm", () => {
  it("renders an input per field: selects for enums, text inputs for numbers and strings", () => {
    render(<SchemaForm schema={ACTIVE_SESSIONS} onSubmit={vi.fn()} />);

    const state = screen.getByLabelText("State");
    expect(state.tagName).toBe("SELECT");
    expect(Array.from((state as HTMLSelectElement).options).map((o) => o.textContent)).toEqual([
      "Server default",
      "active",
      "idle",
      "idle in transaction",
    ]);
    expect(screen.getByLabelText("Limit")).toHaveAttribute("inputmode", "numeric");
    expect(screen.getByLabelText("Min duration seconds")).toHaveAttribute("inputmode", "decimal");
    expect(screen.getByLabelText("Schema name")).toHaveAttribute("inputmode", "text");
    expect(screen.getByText(/Maximum rows to return\. integer, 1 to 100, optional/)).toBeInTheDocument();
  });

  it("says so when the tool takes no parameters and submits an empty object", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<SchemaForm schema={{ type: "object", properties: {} }} onSubmit={onSubmit} />);
    expect(screen.getByText("This tool takes no parameters.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Run diagnostic" }));
    expect(onSubmit).toHaveBeenCalledWith({});
  });

  it("submits only the fields the user filled in, with typed values", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<SchemaForm schema={ACTIVE_SESSIONS} onSubmit={onSubmit} />);

    await user.selectOptions(screen.getByLabelText("State"), "idle");
    await user.type(screen.getByLabelText("Limit"), "15");
    await user.click(screen.getByRole("button", { name: "Run diagnostic" }));

    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ state: "idle", limit: 15 });
  });

  it("shows the problem next to the field and does not submit invalid input", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<SchemaForm schema={ACTIVE_SESSIONS} onSubmit={onSubmit} />);

    const limit = screen.getByLabelText("Limit");
    await user.type(limit, "1000");
    await user.click(screen.getByRole("button", { name: "Run diagnostic" }));

    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Must be between 1 and 100.");
    expect(limit).toHaveAttribute("aria-invalid", "true");
    expect(limit.getAttribute("aria-describedby")).toContain(screen.getByRole("alert").id);
  });

  it("marks required fields and blocks submission until they are filled", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<SchemaForm schema={{ ...ACTIVE_SESSIONS, required: ["limit"] }} onSubmit={onSubmit} />);

    expect(screen.getByLabelText(/^Limit/)).toHaveAttribute("aria-required", "true");
    await user.click(screen.getByRole("button", { name: "Run diagnostic" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Required.");
  });
});
