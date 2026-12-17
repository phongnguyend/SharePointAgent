namespace SharePointAgent.Infrastructure;

internal static class StoryboardRules
{
    internal const int MinScenes = 2;
    internal const int MaxScenes = 24;
    internal const int MaxSeconds = 600;
    internal const int MaxTitle = 120;
    internal const int MaxLocale = 20;
    internal const int MaxSceneTitle = 80;
    internal const int MaxSceneText = 2000;
    internal const int MaxBlocks = 6;
    internal const int MaxRows = 3;
    internal const int MaxColumns = 3;
    internal const int MaxGraphicRows = 2;
    internal const int MaxGraphicColumns = 2;
    internal const int MaxLabel = 48;
    internal const int MaxValue = 64;
    internal const int MaxCue = 100;
    internal const int MinEntries = 2;
    internal const int MaxEntries = 4;
    internal const int MaxEntryLabel = 24;
    internal const int MaxEntryValue = 32;
    internal const int MaxCounterDigits = 15;

    internal static readonly string Instructions = $"""
        Validate every scene before returning JSON. Fix violations silently and return only the finished storyboard.
        - Use {MinScenes} to {MaxScenes} scenes totaling at most {MaxSeconds} seconds. Use only the integer durations in the engine's seconds enum.
        - Require a nonblank project title (up to {MaxTitle} characters) and locale (up to {MaxLocale}).
          Each scene needs a nonblank title (up to {MaxSceneTitle}), narration and visualPrompt (each up to {MaxSceneText}), even for animated screens.
        - Each composition needs 1 to {MaxBlocks} blocks. Start row at 1. Each next block stays in that row or advances exactly one row.
          Use at most {MaxRows} rows and {MaxColumns} blocks per row. Row and weight must be integers from 1 to 3.
          If any block has entries, the entire scene has at most {MaxGraphicRows} rows. Each row containing graphics has at most {MaxGraphicColumns} blocks, including text.
        - Block label and value are strings up to {MaxLabel} and {MaxValue} characters respectively. Use "" for unused text, never null.
          Every block and entry needs a cue of at most {MaxCue} characters or "".
        - For panel, step and note, supply a nonblank label or value. For metric and counter, supply both.
          All five kinds require entries = [].
        - Counter value must contain one nonnegative amount with at most {MaxCounterDigits} digits total. Use 1 to 12 ungrouped integer digits
          or comma-separated thousands, optionally followed by a decimal point and 1 to 6 digits. Units may surround the number.
          For a range or signed amount use a metric instead.
        - For dashboard, timeline, diagram, bar, line, area and pie, require a nonblank block label and {MinEntries} to {MaxEntries} entries.
          Each entry needs a nonblank label (up to {MaxEntryLabel} characters) and nonblank value (up to {MaxEntryValue}).
        - For bar, line, area and pie, entry values are numeric strings such as "1250.50". Use 1 to 12 ASCII digits,
          optionally followed by a decimal point and 1 to 6 digits. No signs, spaces, grouping, units or percent symbols.
          Put the shared unit in the block value. At least one pie value must be positive.
          Use text blocks if a chart would require changing facts or inventing entries.
        """;
}
