using System.Linq.Expressions;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Magic.IndexedDb.Helpers;
using Magic.IndexedDb.LinqTranslation.Models;

namespace Magic.IndexedDb;

/// <summary>Builds an atomic conditional operation across protected tables in one managed database.</summary>
public sealed class MagicProtectedBatch
{
    private readonly JsonArray _entries = new();
    private IndexedDbManager? _manager;
    private string? _database;
    private bool _hasWrites;

    /// <summary>Requires the exact key represented by the supplied record to be absent.</summary>
    public MagicProtectedBatch ExpectAbsent<T>(IMagicQuery<T> table, T record) where T : class =>
        Add<T, object>(table, record, null, "check", null);

    /// <summary>Requires a row to have the supplied value of a direct persisted property.</summary>
    public MagicProtectedBatch ExpectToken<T, TToken>(IMagicQuery<T> table, T expected,
        Expression<Func<T, TToken>> token) where T : class =>
        Add(table, expected, token, "check", null);

    /// <summary>Inserts a record if its primary key is absent.</summary>
    public MagicProtectedBatch Insert<T>(IMagicQuery<T> table, T record) where T : class =>
        Add<T, object>(table, record, null, "insert", record);

    /// <summary>Replaces a record if its token matches. The primary key must remain the same.</summary>
    public MagicProtectedBatch Replace<T, TToken>(IMagicQuery<T> table, T expected,
        Expression<Func<T, TToken>> token, T replacement) where T : class
    {
        ArgumentNullException.ThrowIfNull(replacement);
        return Add(table, expected, token, "replace", replacement);
    }

    /// <summary>Deletes a record if its token matches.</summary>
    public MagicProtectedBatch Delete<T, TToken>(IMagicQuery<T> table, T expected,
        Expression<Func<T, TToken>> token) where T : class =>
        Add(table, expected, token, "delete", null);

    /// <summary>Commits all mutations or returns a conflict without writing any of them.</summary>
    public Task<MagicConditionalMutationResult> CommitAsync(CancellationToken cancellationToken = default) =>
        CommitCoreAsync(enforceBatchSize: true, cancellationToken);

    internal Task<MagicConditionalMutationResult> CommitSingleInsertAsync(CancellationToken cancellationToken)
    {
        if (_entries.Count != 3 ||
            _entries[0]?["operation"]?.GetValue<string>() != "check" || _entries[0]?["member"] is null ||
            _entries[1]?["operation"]?.GetValue<string>() != "check" || _entries[1]?["member"] is null ||
            _entries[2]?["operation"]?.GetValue<string>() != "insert")
            throw new InvalidOperationException("A single protected insert requires exactly two token guards and one insert.");

        // Reject repeated rows before dispatch. The browser also checks using
        // IndexedDB key comparison before it reads or writes any records.
        for (var first = 0; first < _entries.Count; first++)
        {
            for (var second = first + 1; second < _entries.Count; second++)
            {
                if (JsonNode.DeepEquals(_entries[first]?["store"], _entries[second]?["store"]) &&
                    JsonNode.DeepEquals(_entries[first]?["key"], _entries[second]?["key"]))
                    throw new InvalidOperationException("A single protected insert requires three distinct rows.");
            }
        }
        return CommitCoreAsync(enforceBatchSize: false, cancellationToken);
    }

    private async Task<MagicConditionalMutationResult> CommitCoreAsync(bool enforceBatchSize, CancellationToken cancellationToken)
    {
        if (!_hasWrites || _manager is null || _database is null)
            throw new InvalidOperationException("A protected batch requires a mutation.");

        var json = _entries.ToJsonString();
        if (enforceBatchSize && Encoding.UTF8.GetByteCount(json) > 2 * 1024 * 1024)
            throw new InvalidOperationException("A protected batch cannot exceed 2 MiB of serialized arguments.");
        using var payload = JsonDocument.Parse(json);
        return await _manager.ConditionalProtectedBatchAsync(_database, payload.RootElement.Clone(), cancellationToken)
            ? MagicConditionalMutationResult.Applied : MagicConditionalMutationResult.Conflict;
    }

    private MagicProtectedBatch Add<T, TToken>(IMagicQuery<T> source, T expected,
        Expression<Func<T, TToken>>? token, string operation, T? replacement) where T : class
    {
        ArgumentNullException.ThrowIfNull(expected);
        if (source is not MagicQuery<T> query || (_manager is not null &&
            (_manager != query.Manager || _database != query.DatabaseName)))
            throw new ArgumentException("All tables must belong to the same managed database context.", nameof(source));
        if (_entries.Count == 32)
            throw new InvalidOperationException("A protected batch can include at most 32 rows.");
        if (token is null && operation is "replace" or "delete")
            throw new ArgumentNullException(nameof(token));

        var settings = query.Manager.Settings(query.DatabaseName);
        var serialized = MagicSerializationHelper.SerializeObjectToJsonElement(expected, settings);
        var member = token is null ? null : MagicEncryptedQueryExtensions.MappedMember(token).JsPropertyName;
        var entry = new JsonObject
        {
            ["store"] = query.SchemaName,
            ["key"] = MagicEncryptedQueryExtensions.KeyOf(expected, serialized),
            ["member"] = member,
            ["expected"] = member is null ? null : JsonNode.Parse(serialized.GetProperty(member).GetRawText()),
            ["operation"] = operation,
            ["replacement"] = replacement is null ? null : JsonNode.Parse(
                MagicSerializationHelper.SerializeObjectToJsonElement(replacement, settings).GetRawText())
        };
        _entries.Add(entry);
        _manager = query.Manager;
        _database = query.DatabaseName;
        _hasWrites |= operation != "check";
        return this;
    }
}
