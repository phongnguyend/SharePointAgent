using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Schema;

namespace SharePointAgent.Infrastructure;

internal static class StoryboardSchema
{
    private static readonly JsonElement Screens = Create(Enumerable.Range(3, 88).ToArray());
    private static readonly JsonElement Footage = Create([3, 5, 10, 15, 30]);
    private static readonly JsonElement SelfForcing = Create([3, 5, 15, 30, 60]);

    public static JsonElement ForEngine(string? engine) => engine switch
    {
        "wan21" or "ltx2" => Footage,
        "self-forcing" => SelfForcing,
        _ => Screens
    };

    private static JsonElement Create(int[] seconds)
    {
        // Derive the wire shape from the records. Use strict JSON numbers even though
        // the web serializer also accepts numbers encoded as strings.
        var options = new JsonSerializerOptions(JsonSerializerDefaults.General)
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase
        };
        options.MakeReadOnly(populateMissingResolver: true);
        var schema = options.GetJsonSchemaAsNode(typeof(StudioPlan), new JsonSchemaExporterOptions
        {
            TreatNullObliviousAsNonNullable = true,
            TransformSchemaNode = (context, node) =>
            {
                var field = node.AsObject();
                field.Remove("default");
                if (field["properties"] is JsonObject properties)
                {
                    field["additionalProperties"] = false;
                    field["required"] = JsonSerializer.SerializeToNode(properties.Select(p => p.Key).ToArray());
                }
                switch (context.PropertyInfo?.Name)
                {
                    case "seconds":
                        field["enum"] = JsonSerializer.SerializeToNode(seconds);
                        break;
                    case "theme":
                        field["enum"] = new JsonArray("ocean", "forest", "plum");
                        break;
                    case "transition":
                        field["enum"] = new JsonArray("fade", "slide", "zoom");
                        break;
                    case "reveal":
                        field["enum"] = new JsonArray("sequence", "rows", "together");
                        break;
                    case "kind":
                        field["enum"] = new JsonArray("metric", "panel", "step", "note", "counter", "bar",
                            "line", "area", "pie", "dashboard", "timeline", "diagram");
                        break;
                    case "row" or "weight":
                        field["enum"] = new JsonArray(1, 2, 3);
                        break;
                    case "entries":
                        field["type"] = "array";
                        field["description"] = "Use [] for text, metrics and counters. Graphics require 2 to 4 entries.";
                        break;
                }
                return field;
            }
        });
        return JsonSerializer.SerializeToElement(schema);
    }
}
