//! Portable context metadata. Canonical source storage and artifact acceptance belong to the app.
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum ContextInput {
    Text {
        source: ContextSource,
        #[serde(rename = "mediaType")]
        media_type: String,
        text: String,
    },
    Image {
        source: ContextSource,
        #[serde(rename = "mediaType")]
        media_type: String,
        data: String,
    },
    Pdf {
        source: ContextSource,
        #[serde(rename = "mediaType")]
        media_type: String,
        data: String,
    },
    Reference {
        id: String,
        revision: String,
        #[serde(rename = "mediaType")]
        media_type: String,
    },
}
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextSource {
    pub id: String,
    pub revision: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uri: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<SourceLocation>,
}
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceLocation {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub document_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_end: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub section: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextManifest {
    #[serde(flatten)]
    pub source: ContextSource,
    pub media_type: String,
    pub bytes: u32,
    pub sha256: String,
    pub origin: String,
    pub expires_at: Option<String>,
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactRequest {
    pub name: String,
    pub media_type: String,
}
/// The requested artifact or a file a sandboxed run made. A file is named by its path in the
/// run's folder; check it before using it as a path.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftArtifact {
    pub name: String,
    pub media_type: String,
    pub id: String,
    pub status: String,
    pub content: String,
    /// `base64` when `content` is not the text itself.
    pub encoding: Option<String>,
    pub sha256: String,
    pub source_ids: Vec<String>,
}
/// Files a sandboxed run made that did not fit the limits.
#[derive(Debug, Deserialize)]
pub struct OmittedArtifacts {
    pub count: u64,
    pub names: Vec<String>,
}
/// Files a sandboxed run deleted from its folder. `names` may be shorter than `count`.
#[derive(Debug, Deserialize)]
pub struct RemovedFiles {
    pub count: u64,
    pub names: Vec<String>,
}
/// What a setup profile made available to a sandboxed run.
#[derive(Debug, Deserialize)]
pub struct UsedSetupProfile {
    pub id: String,
    pub name: String,
    pub version: String,
    pub skills: Vec<String>,
    /// The rules file that was loaded; `None` when the profile has none for this agent.
    pub rules: Option<String>,
}
pub(crate) fn bounded(value: Option<&Value>, limit: usize, empty: bool) -> bool {
    value
        .and_then(Value::as_str)
        .is_some_and(|s| (empty || !s.is_empty()) && s.encode_utf16().count() <= limit)
}
pub(crate) fn id(value: Option<&Value>) -> bool {
    value.and_then(Value::as_str).is_some_and(|s| {
        !s.is_empty()
            && s.len() <= 128
            && s.as_bytes()[0].is_ascii_alphanumeric()
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._:-".contains(&c))
    })
}
pub(crate) fn digest(value: Option<&Value>) -> bool {
    value.and_then(Value::as_str).is_some_and(|s| {
        s.len() == 64
            && s.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}
fn media(value: Option<&Value>) -> bool {
    matches!(
        value.and_then(Value::as_str),
        Some(
            "text/plain"
                | "text/markdown"
                | "image/png"
                | "image/jpeg"
                | "image/webp"
                | "application/pdf"
        )
    )
}
fn positive(value: Option<&Value>, max: u64) -> bool {
    value
        .and_then(Value::as_u64)
        .is_some_and(|n| n > 0 && n <= max)
}
pub(crate) fn source_valid(value: &Value) -> bool {
    let Some(source) = value.as_object() else {
        return false;
    };
    if !id(source.get("id"))
        || !id(source.get("revision"))
        || !digest(source.get("sha256"))
        || !media(source.get("mediaType"))
        || !positive(source.get("bytes"), 33_554_432)
        || !matches!(
            source.get("origin").and_then(Value::as_str),
            Some("inline" | "reference" | "retrieval")
        )
    {
        return false;
    }
    if source.contains_key("title") && !bounded(source.get("title"), 256, true) {
        return false;
    }
    if let Some(uri) = source.get("uri") {
        let Some(text) = uri.as_str() else {
            return false;
        };
        if !bounded(Some(uri), 2048, false)
            || text.chars().any(char::is_whitespace)
            || !(text.starts_with("https://") || text.starts_with("app://"))
        {
            return false;
        }
        let Ok(parsed) = reqwest::Url::parse(text) else {
            return false;
        };
        if !parsed.username().is_empty() || parsed.password().is_some() {
            return false;
        }
    }
    if source.get("expiresAt").is_some_and(|value| {
        !value
            .as_str()
            .is_some_and(crate::validation::timestamp_valid)
    }) {
        return false;
    }
    if let Some(location) = source.get("location") {
        let Some(location) = location.as_object() else {
            return false;
        };
        for key in ["documentId", "threadId", "messageId"] {
            if location.contains_key(key) && !id(location.get(key)) {
                return false;
            }
        }
        if location.contains_key("section") && !bounded(location.get("section"), 256, true) {
            return false;
        }
        for key in ["page", "pageEnd", "startLine", "endLine"] {
            if location.contains_key(key) && !positive(location.get(key), 1_000_000) {
                return false;
            }
        }
        for (start, end) in [("page", "pageEnd"), ("startLine", "endLine")] {
            if let Some(end) = location.get(end) {
                if !location
                    .get(start)
                    .is_some_and(|start| start.as_u64() <= end.as_u64())
                {
                    return false;
                }
            }
        }
    }
    true
}
/// A relative path without an empty, `.` or `..` part, backslash or control character.
fn artifact_name(value: Option<&Value>) -> bool {
    bounded(value, 512, false)
        && value.and_then(Value::as_str).is_some_and(|name| {
            !name.chars().any(|c| c < ' ' || c == '\\')
                && name.split('/').all(|part| !matches!(part, "" | "." | ".."))
        })
}
fn artifact_media(value: Option<&Value>) -> bool {
    bounded(value, 127, false)
        && value
            .and_then(Value::as_str)
            .and_then(|media| media.split_once('/'))
            .is_some_and(|(kind, name)| {
                !kind.is_empty()
                    && kind.bytes().all(|c| c.is_ascii_lowercase())
                    && !name.is_empty()
                    && name.bytes().all(|c| {
                        c.is_ascii_lowercase() || c.is_ascii_digit() || b".+-".contains(&c)
                    })
            })
}
fn names_valid(value: &Value, limit: usize) -> bool {
    value
        .get("count")
        .and_then(Value::as_u64)
        .is_some_and(|n| n > 0)
        && value
            .get("names")
            .and_then(Value::as_array)
            .is_some_and(|names| {
                names.len() <= limit && names.iter().all(|name| artifact_name(Some(name)))
            })
}
pub(crate) fn optional_omitted<'de, D: Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<OmittedArtifacts>, D::Error> {
    let value = Value::deserialize(d)?;
    if !names_valid(&value, 20) {
        return Err(serde::de::Error::custom("Invalid omitted artifacts"));
    }
    serde_json::from_value(value)
        .map(Some)
        .map_err(serde::de::Error::custom)
}
pub(crate) fn optional_removed<'de, D: Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<RemovedFiles>, D::Error> {
    let value = Value::deserialize(d)?;
    if !names_valid(&value, 200) {
        return Err(serde::de::Error::custom("Invalid removed files"));
    }
    serde_json::from_value(value)
        .map(Some)
        .map_err(serde::de::Error::custom)
}
pub(crate) fn optional_profile<'de, D: Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<UsedSetupProfile>, D::Error> {
    let value = Value::deserialize(d)?;
    let valid = id(value.get("id"))
        && bounded(value.get("name"), 100, false)
        && bounded(value.get("version"), 128, false)
        && value
            .get("skills")
            .and_then(Value::as_array)
            .is_some_and(|skills| {
                skills.len() <= 100 && skills.iter().all(|skill| id(Some(skill)))
            })
        && value
            .get("rules")
            .is_some_and(|rules| rules.is_null() || bounded(Some(rules), 100, false));
    if !valid {
        return Err(serde::de::Error::custom("Invalid setup profile"));
    }
    serde_json::from_value(value)
        .map(Some)
        .map_err(serde::de::Error::custom)
}
fn artifact_valid(value: &Value) -> bool {
    let Some(artifact) = value.as_object() else {
        return false;
    };
    if !artifact_name(artifact.get("name"))
        || !artifact_media(artifact.get("mediaType"))
        || !bounded(artifact.get("content"), 1_400_000, true)
        || !digest(artifact.get("sha256"))
        || artifact.get("status").and_then(Value::as_str) != Some("draft")
        || artifact
            .get("encoding")
            .is_some_and(|encoding| encoding.as_str() != Some("base64"))
    {
        return false;
    }
    let Some(uuid) = artifact.get("id").and_then(Value::as_str) else {
        return false;
    };
    if uuid.len() != 36
        || !uuid.bytes().enumerate().all(|(n, b)| {
            if [8, 13, 18, 23].contains(&n) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
    {
        return false;
    }
    artifact
        .get("sourceIds")
        .and_then(Value::as_array)
        .is_some_and(|refs| refs.len() <= 16 && refs.iter().all(|value| id(Some(value))))
}
pub(crate) fn optional_sources<'de, D: Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<Vec<ContextManifest>>, D::Error> {
    let value = Value::deserialize(d)?;
    if !value
        .as_array()
        .is_some_and(|sources| sources.len() <= 16 && sources.iter().all(source_valid))
    {
        return Err(serde::de::Error::custom("Invalid source manifests"));
    }
    serde_json::from_value(value)
        .map(Some)
        .map_err(serde::de::Error::custom)
}
pub(crate) fn optional_artifacts<'de, D: Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<Vec<DraftArtifact>>, D::Error> {
    let value = Value::deserialize(d)?;
    if !value
        .as_array()
        .is_some_and(|artifacts| artifacts.len() <= 33 && artifacts.iter().all(artifact_valid))
    {
        return Err(serde::de::Error::custom("Invalid draft artifacts"));
    }
    serde_json::from_value(value)
        .map(Some)
        .map_err(serde::de::Error::custom)
}
pub(crate) fn optional_media<'de, D: Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<BTreeMap<String, Vec<String>>>, D::Error> {
    let value = Value::deserialize(d)?;
    if !value.as_object().is_some_and(|catalog| {
        catalog.values().all(|types| {
            types.as_array().is_some_and(|types| {
                types.len() <= 6 && types.iter().all(|value| media(Some(value)))
            })
        })
    }) {
        return Err(serde::de::Error::custom("Invalid input media catalog"));
    }
    serde_json::from_value(value)
        .map(Some)
        .map_err(serde::de::Error::custom)
}
#[cfg(any(feature = "blocking", feature = "async"))]
pub(crate) fn relationships_valid(result: &crate::RunResult) -> bool {
    let sources = result.sources.as_deref().unwrap_or_default();
    let ids: std::collections::BTreeSet<_> =
        sources.iter().map(|source| &source.source.id).collect();
    ids.len() == sources.len()
        && result
            .artifacts
            .as_deref()
            .unwrap_or_default()
            .iter()
            .all(|artifact| {
                let refs: std::collections::BTreeSet<_> = artifact.source_ids.iter().collect();
                refs.len() == artifact.source_ids.len() && refs.iter().all(|id| ids.contains(id))
            })
}

#[cfg(test)]
mod tests {
    use crate::{RunMode, RunRequest, RunResult};
    use serde_json::{json, Value};

    #[test]
    fn sandboxed_run_conformance() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../protocol/fixtures/sandboxed-run.json"
        ))
        .unwrap();
        let mut request = RunRequest::new(
            "my-codex",
            "gpt-6-luna",
            "Read brief.md and make a logo as logo.svg and logo.png.",
        );
        request.mode = Some(RunMode::Sandboxed);
        request.workspace = Some("brand-brief".into());
        request.workspace_copy = true;
        request.profile = Some("brand-setup".into());
        assert_eq!(serde_json::to_value(request).unwrap(), fixture["request"]);

        let parse = |value: &Value| serde_json::from_value::<RunResult>(value.clone());
        let result = parse(&fixture["result"]).unwrap();
        let artifacts = result.artifacts.unwrap();
        assert_eq!(artifacts[0].encoding, None);
        assert_eq!(artifacts[1].encoding.as_deref(), Some("base64"));
        assert_eq!(result.omitted_artifacts.unwrap().count, 2);
        assert_eq!(result.removed_files.unwrap().names, ["logo/draft.svg"]);
        let profile = result.profile.unwrap();
        assert_eq!(
            (profile.version.as_str(), profile.rules),
            ("v1.a1b2c3", None)
        );
        for change in fixture["invalidArtifacts"].as_array().unwrap() {
            let mut value = fixture["result"].clone();
            let mut artifact = value["artifacts"][0].clone();
            for (key, field) in change.as_object().unwrap() {
                artifact[key] = field.clone();
            }
            value["artifacts"] = json!([artifact]);
            assert!(parse(&value).is_err(), "{change}");
        }
        for omitted in fixture["invalidOmitted"].as_array().unwrap() {
            for field in ["omittedArtifacts", "removedFiles"] {
                let mut value = fixture["result"].clone();
                value[field] = omitted.clone();
                assert!(parse(&value).is_err(), "{field} {omitted}");
            }
        }
        for change in fixture["invalidProfiles"].as_array().unwrap() {
            let mut value = fixture["result"].clone();
            for (key, field) in change.as_object().unwrap() {
                value["profile"][key] = field.clone();
            }
            assert!(parse(&value).is_err(), "{change}");
        }
    }
}
