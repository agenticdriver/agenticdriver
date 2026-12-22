//! Managed vendor CLIs on the host, separate from sign-in and inference.
use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The vendor CLIs a host can manage.
pub const PROVIDER_RUNTIME_KINDS: [&str; 3] = ["codex", "claude-code", "antigravity"];

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub enum ProviderRuntimeRequest {
    Status {
        kind: String,
    },
    Check {
        kind: String,
    },
    Install {
        kind: String,
    },
    Update {
        kind: String,
    },
    Rollback {
        kind: String,
    },
    Configure {
        kind: String,
        #[serde(rename = "automaticUpdates")]
        automatic_updates: bool,
    },
    Cancel {
        kind: String,
        id: String,
    },
}
impl ProviderRuntimeRequest {
    fn kind(&self) -> &str {
        match self {
            Self::Status { kind }
            | Self::Check { kind }
            | Self::Install { kind }
            | Self::Update { kind }
            | Self::Rollback { kind }
            | Self::Configure { kind, .. }
            | Self::Cancel { kind, .. } => kind,
        }
    }
}
#[derive(Clone, Serialize, Deserialize)]
pub struct ProviderRuntimeError {
    pub code: String,
    pub message: String,
}
/// The version in use. `binary` is a path on the execution host.
#[derive(Clone, Serialize, Deserialize)]
pub struct ProviderRuntimeActive {
    pub version: String,
    pub binary: String,
}
/// The vendor's latest release, and when the host first saw it.
#[derive(Clone, Serialize, Deserialize)]
pub struct ProviderRuntimeLatest {
    pub version: String,
    pub since: String,
}
/// The last installation, update or rollback.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderRuntimeAttempt {
    pub id: String,
    pub phase: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub download_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<u64>,
    pub can_cancel: bool,
    pub updated_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ProviderRuntimeError>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderRuntimeInfo {
    pub kind: String,
    pub platform: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active: Option<ProviderRuntimeActive>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest: Option<ProviderRuntimeLatest>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checked_at: Option<String>,
    pub automatic_updates: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attempt: Option<ProviderRuntimeAttempt>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ProviderRuntimeError>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct ProviderRuntimeSnapshot {
    pub version: u32,
    pub runtimes: Vec<ProviderRuntimeInfo>,
}
fn failure(code: &str, message: &str) -> Error {
    Error::Driver(crate::DriverError {
        code: code.into(),
        message: message.into(),
        retryable: false,
        outcome: None,
        resets_at: None,
        alternatives: None,
    })
}
fn uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            14 => (b'1'..=b'8').contains(&b),
            19 => b"89aAbB".contains(&b),
            _ => b.is_ascii_hexdigit(),
        })
}
fn text(s: &str, limit: usize) -> bool {
    !s.is_empty() && s.len() <= limit
}
fn version(s: &str) -> bool {
    let parts: Vec<&str> = s.split('.').collect();
    parts.len() == 3
        && parts
            .iter()
            .all(|p| (1..=9).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()))
}
fn problem(e: &Option<ProviderRuntimeError>) -> bool {
    e.as_ref()
        .is_none_or(|e| text(&e.code, 80) && text(&e.message, 512))
}
fn attempt_valid(a: &ProviderRuntimeAttempt) -> bool {
    let running = matches!(a.phase.as_str(), "downloading" | "verifying" | "checking");
    (running || matches!(a.phase.as_str(), "installed" | "failed" | "cancelled"))
        && uuid(&a.id)
        && a.version.as_deref().is_none_or(version)
        && a.total_bytes
            .is_none_or(|total| total > 0 && total <= 9_007_199_254_740_991)
        && a.download_bytes <= a.total_bytes.unwrap_or(0)
        && (!a.can_cancel || running)
        && crate::validation::timestamp_valid(&a.updated_at)
        && problem(&a.error)
        && (a.phase == "failed") == a.error.is_some()
}
pub(crate) fn validate_request(r: &ProviderRuntimeRequest) -> Result<()> {
    let id_valid = match r {
        ProviderRuntimeRequest::Cancel { id, .. } => uuid(id),
        _ => true,
    };
    if id_valid && PROVIDER_RUNTIME_KINDS.contains(&r.kind()) {
        Ok(())
    } else {
        Err(failure(
            "INVALID_RUNTIME_REQUEST",
            "Choose a supported runtime operation.",
        ))
    }
}
pub(crate) fn snapshot(
    value: Value,
    request: &ProviderRuntimeRequest,
) -> Result<ProviderRuntimeSnapshot> {
    let invalid = || {
        failure(
            "INVALID_RESPONSE",
            "The host returned invalid or mismatched runtime state.",
        )
    };
    let s: ProviderRuntimeSnapshot = serde_json::from_value(value).map_err(|_| invalid())?;
    if s.version != 2 || s.runtimes.len() != 1 {
        return Err(invalid());
    }
    let r = &s.runtimes[0];
    let timestamp = |s: &String| crate::validation::timestamp_valid(s);
    let answers = match request {
        ProviderRuntimeRequest::Configure {
            automatic_updates, ..
        } => r.automatic_updates == *automatic_updates,
        ProviderRuntimeRequest::Cancel { id, .. } => {
            r.attempt.as_ref().is_some_and(|a| &a.id == id)
        }
        _ => true,
    };
    if answers
        && r.kind == request.kind()
        && r.platform == "linux-x64"
        && r.active
            .as_ref()
            .is_none_or(|a| version(&a.version) && text(&a.binary, 4096))
        && r.previous.as_deref().is_none_or(version)
        && r.latest
            .as_ref()
            .is_none_or(|l| version(&l.version) && timestamp(&l.since))
        && r.checked_at.as_ref().is_none_or(timestamp)
        && r.attempt.as_ref().is_none_or(attempt_valid)
        && problem(&r.error)
    {
        Ok(s)
    } else {
        Err(invalid())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    const FIXTURE: &str = include_str!("../../../protocol/fixtures/provider-runtimes.json");

    #[test]
    fn runtime_contract_conformance() {
        let fixture: Value = serde_json::from_str(FIXTURE).unwrap();
        let accepted = |value: &Value| {
            serde_json::from_value::<ProviderRuntimeRequest>(value.clone())
                .is_ok_and(|r| validate_request(&r).is_ok())
        };
        for value in fixture["validRequests"].as_array().unwrap() {
            assert!(accepted(value), "{value}");
        }
        for value in fixture["invalidRequests"].as_array().unwrap() {
            assert!(!accepted(value), "{value}");
        }
        let status = ProviderRuntimeRequest::Status {
            kind: "codex".into(),
        };
        let valid = &fixture["snapshot"];
        let parsed = snapshot(valid.clone(), &status).ok().unwrap();
        assert_eq!(&serde_json::to_value(parsed).unwrap(), valid);
        let one = |runtime: &Value| json!({ "version": 2, "runtimes": [runtime] });
        for value in fixture["validRuntimes"].as_array().unwrap() {
            assert!(snapshot(one(value), &status).is_ok(), "{value}");
        }
        for value in fixture["invalidRuntimes"].as_array().unwrap() {
            assert!(snapshot(one(value), &status).is_err(), "{value}");
        }
        let mut stale = valid.clone();
        stale["version"] = 1.into();
        assert!(snapshot(stale, &status).is_err());
        let id = valid["runtimes"][0]["attempt"]["id"].as_str().unwrap();
        for (request, answered) in [
            (
                json!({ "action": "cancel", "kind": "codex", "id": id }),
                true,
            ),
            (
                json!({ "action": "cancel", "kind": "codex", "id": id.replacen('8', "9", 1) }),
                false,
            ),
            (
                json!({ "action": "configure", "kind": "codex", "automaticUpdates": true }),
                true,
            ),
            (
                json!({ "action": "configure", "kind": "codex", "automaticUpdates": false }),
                false,
            ),
        ] {
            let request: ProviderRuntimeRequest = serde_json::from_value(request).unwrap();
            assert_eq!(snapshot(valid.clone(), &request).is_ok(), answered);
        }
    }
}
