use agenticdriver::{ConfigureProvider, DeviceAccess, ManagementSnapshot};

#[test]
fn provider_settings_preserve_absent_empty_and_explicit_overrides() {
    let state: ManagementSnapshot =
        serde_json::from_str(include_str!("../../../protocol/fixtures/management.json")).unwrap();
    assert!(state.providers[0].models.is_none());
    assert_eq!(state.providers[1].models.as_ref().unwrap().len(), 0);
    assert_eq!(
        state.providers[2].models.as_ref().unwrap(),
        &vec!["explicit".to_owned()]
    );
    for provider in state.providers {
        let request = ConfigureProvider {
            remove: false,
            revision: state.revision.clone(),
            provider: provider.clone(),
            api_key: None,
        };
        let wire = serde_json::to_value(request).unwrap();
        assert!(wire.get("apiKey").is_none());
        if provider.models.is_none() {
            assert!(wire["provider"].get("models").is_none());
        } else {
            assert_eq!(
                wire["provider"]["models"],
                serde_json::to_value(provider.models.unwrap()).unwrap()
            );
        }
    }
}

#[test]
fn setup_catalog_and_native_tool_setting_roundtrip() {
    let original: serde_json::Value = serde_json::from_str(include_str!(
        "../../../protocol/fixtures/management-catalog.json"
    ))
    .unwrap();
    let state: ManagementSnapshot = serde_json::from_value(original.clone()).unwrap();
    assert_eq!(
        state.provider_definitions.as_ref().unwrap()[0].methods[0].credential_owner,
        "native-runtime"
    );
    assert_eq!(state.providers[0].application_tools.as_deref(), Some("mcp"));
    assert_eq!(serde_json::to_value(&state).unwrap(), original);
    let grant = &state.device_grants.as_ref().unwrap()[0];
    assert_eq!(grant.access, DeviceAccess::Ask);
    let profiles = state.setup_profiles.as_ref().unwrap();
    assert_eq!(
        profiles[0].left_out.as_ref().unwrap()[0].name,
        "issue-tracker"
    );
    assert!(profiles[1].error.is_some());
    let mut unknown = original.clone();
    unknown["deviceGrants"][0]["access"] = "always".into();
    assert!(serde_json::from_value::<ManagementSnapshot>(unknown).is_err());
    let input = ConfigureProvider {
        remove: false,
        revision: state.revision,
        provider: state.providers[0].clone(),
        api_key: None,
    };
    let wire = serde_json::to_value(input).unwrap();
    assert_eq!(wire["provider"]["applicationTools"], "mcp");
    assert_eq!(wire["provider"]["models"], serde_json::json!([]));
}

#[test]
fn error_info_conformance() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("../../../protocol/fixtures/error-info.json")).unwrap();
    let parse =
        |v: &serde_json::Value| serde_json::from_value::<agenticdriver::DriverError>(v.clone());
    for value in fixture["invalid"].as_array().unwrap() {
        assert!(parse(value).is_err(), "{value}");
    }
    for value in fixture["valid"].as_array().unwrap() {
        assert!(parse(value).is_ok(), "{value}");
    }
    let limited = parse(&fixture["valid"][1]).unwrap();
    assert_eq!(
        limited.resets_at.as_deref(),
        Some("2026-12-22T15:00:00.000Z")
    );
    assert_eq!(limited.alternatives.unwrap(), ["claude-home", "claude-lab"]);
}
