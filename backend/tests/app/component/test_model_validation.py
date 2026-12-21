# ========= Copyright 2025-2026 @ Eigent.ai All Rights Reserved. =========
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.
# ========= Copyright 2025-2026 @ Eigent.ai All Rights Reserved. =========

from unittest.mock import MagicMock, patch

import pytest
from camel.models import ModelProcessingError

from app.component.model_validation import (
    EXPECTED_TOOL_RESULT,
    ValidationErrorType,
    ValidationResult,
    ValidationStage,
    _validation_effort_config,
    categorize_error,
    create_agent,
    format_raw_error,
    validate_model_with_details,
)
from app.workspace_config import ModelCapabilityRegistry


def test_validation_applies_catalog_chat_transport_to_initializer():
    metadata = next(
        item
        for item in ModelCapabilityRegistry().catalog.models
        if item.model_platform == "azure"
    ).model_dump(mode="json")
    metadata["model_type"] = "fixture-chat-tools"
    metadata["tools_transport"] = "chat_completions"
    config, initializer, platform = _validation_effort_config(
        "azure",
        "fixture-chat-tools",
        "https://provider.invalid",
        {"reasoning_effort": "high"},
        {"api_mode": "responses", "model_capability": metadata},
    )
    assert platform == "azure"
    assert initializer["api_mode"] == "chat_completions"
    assert config == {"reasoning_effort": "high"}


@pytest.mark.parametrize(
    "entrypoint", ["create_agent", "validate_model_with_details"]
)
@pytest.mark.parametrize("cloud", [False, True])
def test_validation_consumes_capability_override_and_uses_responses(
    entrypoint, cloud
):
    metadata = next(
        item
        for item in ModelCapabilityRegistry().catalog.models
        if item.model_platform == "azure"
    ).model_dump(mode="json")
    metadata["model_type"] = "nebula-2027"
    with patch(
        "app.component.model_validation.ModelFactory.create",
        side_effect=RuntimeError("fixture-stop-before-dispatch"),
    ) as factory:
        kwargs = dict(
            model_platform="azure",
            model_type="nebula-2027",
            api_key="fixture-key",
            url="https://proxy.eigent.ai"
            if cloud
            else "https://azure.invalid",
            model_config_dict={"reasoning_effort": "max"},
            model_capability=metadata,
            api_mode="chat_completions",
            api_version="2024-10-21",
        )
        if entrypoint == "create_agent":
            with pytest.raises(RuntimeError, match="fixture-stop"):
                create_agent(**kwargs)
        else:
            result = validate_model_with_details(**kwargs)
            assert result.failed_stage == ValidationStage.MODEL_CREATION
        params = factory.call_args.kwargs
        assert params["model_platform"] == (
            "openai-compatible-model" if cloud else "azure"
        )
        assert params["api_mode"] == "responses"
        assert params["model_config_dict"] == {"reasoning": {"effort": "max"}}
        assert "model_capability" not in params
        assert ("api_version" in params) is not cloud
    assert metadata["model_type"] == "nebula-2027"


def test_unknown_model_validation_sends_the_configured_effort_as_written():
    with patch(
        "app.component.model_validation.ModelFactory.create",
        side_effect=RuntimeError("fixture-stop-before-dispatch"),
    ) as factory:
        result = validate_model_with_details(
            model_platform="azure",
            model_type="unknown-deployment",
            url="https://azure.invalid",
            model_config_dict={"reasoning_effort": "max"},
        )
        assert result.failed_stage == ValidationStage.MODEL_CREATION
        assert "fixture-stop" in result.raw_error_message
        params = factory.call_args.kwargs
        assert params["model_config_dict"] == {"reasoning_effort": "max"}


def test_cloud_unknown_provider_effort_fails_before_model_creation():
    with patch(
        "app.component.model_validation.ModelFactory.create"
    ) as factory:
        result = validate_model_with_details(
            model_platform="azure",
            model_type="unknown-deployment",
            url="https://proxy.eigent.ai",
            model_config_dict={"reasoning_effort": "max"},
        )
        factory.assert_not_called()
        assert result.failed_stage == ValidationStage.MODEL_CREATION
        assert result.error_type == ValidationErrorType.INVALID_CONFIGURATION
        assert "unknown_model" in result.error_message


@pytest.mark.unit
def test_validation_result_initialization():
    """Test ValidationResult initialization."""
    result = ValidationResult()
    assert result.is_valid is False
    assert result.is_tool_calls is False
    assert result.error_type is None
    assert result.error_code is None
    assert result.error_message is None
    assert result.raw_error_message is None
    assert result.error_details == {}
    assert result.validation_stages == {}
    assert result.diagnostic_info == {}
    assert result.successful_stages == []
    assert result.failed_stage is None
    assert result.model_response_info is None
    assert result.tool_call_info is None


@pytest.mark.unit
def test_validation_result_to_dict():
    """Test ValidationResult.to_dict() method."""
    result = ValidationResult()
    result.is_valid = True
    result.is_tool_calls = True
    result.error_type = ValidationErrorType.AUTHENTICATION_ERROR
    result.error_message = "Test error"
    result.raw_error_message = "Raw test error"
    result.validation_stages[ValidationStage.INITIALIZATION] = True
    result.successful_stages.append(ValidationStage.INITIALIZATION)
    result.failed_stage = ValidationStage.MODEL_CREATION

    result_dict = result.to_dict()
    assert result_dict["is_valid"] is True
    assert result_dict["is_tool_calls"] is True
    assert result_dict["error_type"] == "authentication_error"
    assert result_dict["error_message"] == "Test error"
    assert result_dict["raw_error_message"] == "Raw test error"
    assert result_dict["validation_stages"]["initialization"] is True
    assert "initialization" in result_dict["successful_stages"]
    assert result_dict["failed_stage"] == "model_creation"


@pytest.mark.unit
def test_format_short_error():
    """Test formatting of short error message."""
    error = ValueError("Short error message")
    result = format_raw_error(error)
    assert result == "Short error message"


@pytest.mark.unit
def test_format_long_error():
    """Test formatting of long error message with truncation."""
    long_message = "A" * 500
    error = ValueError(long_message)
    result = format_raw_error(error, max_length=100)
    assert len(result) == 103  # 100 + "..."
    assert result.endswith("...")


@pytest.mark.unit
def test_format_error_with_default_max_length():
    """Test formatting with default max_length."""
    long_message = "A" * 400
    error = ValueError(long_message)
    result = format_raw_error(error)
    assert len(result) == 303  # 300 + "..."
    assert result.endswith("...")


@pytest.mark.unit
def test_timeout_error():
    """Test categorization of timeout errors."""
    error = TimeoutError("Request timed out")
    result = categorize_error(error, ValidationStage.MODEL_CALL)
    assert result == ValidationErrorType.TIMEOUT_ERROR


@pytest.mark.unit
def test_connection_error():
    """Test categorization of connection errors."""
    error = ConnectionError("Connection failed")
    result = categorize_error(error, ValidationStage.MODEL_CALL)
    assert result == ValidationErrorType.NETWORK_ERROR


@pytest.mark.unit
def test_model_processing_error_401():
    """Test categorization of 401 errors from ModelProcessingError."""
    error = ModelProcessingError("401 Unauthorized")
    result = categorize_error(error, ValidationStage.MODEL_CREATION)
    assert result == ValidationErrorType.AUTHENTICATION_ERROR


@pytest.mark.unit
def test_model_processing_error_404():
    """Test categorization of 404 errors from ModelProcessingError."""
    error = ModelProcessingError("404 Model not found")
    result = categorize_error(error, ValidationStage.MODEL_CREATION)
    assert result == ValidationErrorType.MODEL_NOT_FOUND


@pytest.mark.unit
def test_model_processing_error_429():
    """Test categorization of 429 errors from ModelProcessingError."""
    error = ModelProcessingError("429 Rate limit exceeded")
    result = categorize_error(error, ValidationStage.MODEL_CALL)
    assert result == ValidationErrorType.RATE_LIMIT_ERROR


@pytest.mark.unit
def test_model_processing_error_quota():
    """Test categorization of quota errors from ModelProcessingError."""
    error = ModelProcessingError("Insufficient quota")
    result = categorize_error(error, ValidationStage.MODEL_CALL)
    assert result == ValidationErrorType.QUOTA_EXCEEDED


@pytest.mark.unit
def test_unknown_error():
    """Test categorization of unknown errors."""
    error = ValueError("Some random error")
    result = categorize_error(error, ValidationStage.MODEL_CALL)
    assert result == ValidationErrorType.UNKNOWN_ERROR


@pytest.mark.unit
def test_http_status_code_401():
    """Test categorization based on HTTP status code 401."""
    error = Exception("401 Unauthorized access")
    result = categorize_error(error, ValidationStage.MODEL_CREATION)
    assert result == ValidationErrorType.AUTHENTICATION_ERROR


@pytest.mark.unit
def test_http_status_code_404():
    """Test categorization based on HTTP status code 404."""
    error = Exception("404 Not found")
    result = categorize_error(error, ValidationStage.MODEL_CREATION)
    assert result == ValidationErrorType.MODEL_NOT_FOUND


@pytest.mark.unit
def test_http_status_code_429():
    """Test categorization based on HTTP status code 429."""
    error = Exception("429 Too many requests")
    result = categorize_error(error, ValidationStage.MODEL_CALL)
    assert result == ValidationErrorType.RATE_LIMIT_ERROR


@pytest.mark.unit
@patch("app.component.model_validation.ModelFactory.create")
@patch("app.component.model_validation.ChatAgent")
def test_create_agent_success(mock_chat_agent, mock_model_factory):
    """Test successful agent creation."""
    mock_model = MagicMock()
    mock_model_factory.return_value = mock_model
    mock_agent_instance = MagicMock()
    mock_chat_agent.return_value = mock_agent_instance

    agent = create_agent(
        model_platform="OPENAI",
        model_type="GPT_4O_MINI",
        api_key="test_key",
    )

    mock_model_factory.assert_called_once()
    mock_chat_agent.assert_called_once()
    assert agent == mock_agent_instance


@pytest.mark.unit
def test_create_agent_invalid_model_type():
    """Test agent creation with invalid model type."""
    with pytest.raises(ValueError, match="Invalid model_type"):
        create_agent(model_platform="OPENAI", model_type=None)


@pytest.mark.unit
def test_create_agent_invalid_model_platform():
    """Test agent creation with invalid model platform."""
    with pytest.raises(ValueError, match="Invalid model_platform"):
        create_agent(model_platform=None, model_type="GPT_4O_MINI")


@pytest.mark.unit
@patch("app.component.model_validation.ModelFactory.create")
@patch("app.component.model_validation.ChatAgent")
def test_create_agent_hardcodes_bedrock_converse_region(
    mock_chat_agent, mock_model_factory
):
    """Test Bedrock Converse validation always uses the hardcoded region."""
    mock_model_factory.return_value = MagicMock()
    mock_chat_agent.return_value = MagicMock()

    create_agent(
        model_platform="aws-bedrock-converse",
        model_type="anthropic.claude-3-5-sonnet",
        api_key="test_key",
    )

    assert mock_model_factory.call_args.kwargs["region_name"] == "us-west-2"


@pytest.mark.unit
def test_validation_missing_model_type():
    """Test validation with missing model type."""
    result = validate_model_with_details(
        model_platform="OPENAI", model_type=""
    )
    assert result.is_valid is False
    assert result.error_type == ValidationErrorType.INVALID_CONFIGURATION
    assert result.failed_stage == ValidationStage.INITIALIZATION
    assert "Model type is required" in result.error_message


@pytest.mark.unit
def test_validation_missing_model_platform():
    """Test validation with missing model platform."""
    result = validate_model_with_details(
        model_platform="", model_type="GPT_4O_MINI"
    )
    assert result.is_valid is False
    assert result.error_type == ValidationErrorType.INVALID_CONFIGURATION
    assert result.failed_stage == ValidationStage.INITIALIZATION
    assert "Model platform is required" in result.error_message


@pytest.mark.unit
@patch("app.component.model_validation.ModelFactory.create")
def test_validation_model_creation_failure(mock_model_factory):
    """Test validation when model creation fails."""
    mock_model_factory.side_effect = ModelProcessingError("401 Unauthorized")

    result = validate_model_with_details(
        model_platform="OPENAI",
        model_type="GPT_4O_MINI",
        api_key="invalid_key",
    )

    assert result.is_valid is False
    assert result.error_type == ValidationErrorType.AUTHENTICATION_ERROR
    assert result.failed_stage == ValidationStage.MODEL_CREATION
    assert result.validation_stages[ValidationStage.INITIALIZATION] is True
    assert ValidationStage.INITIALIZATION in result.successful_stages


@pytest.mark.unit
@patch("app.component.model_validation.ModelFactory.create")
@patch("app.component.model_validation.ChatAgent")
def test_validation_agent_creation_failure(
    mock_chat_agent, mock_model_factory
):
    """Test validation when agent creation fails."""
    mock_model = MagicMock()
    mock_model_factory.return_value = mock_model
    mock_chat_agent.side_effect = Exception("Agent creation failed")

    result = validate_model_with_details(
        model_platform="OPENAI",
        model_type="GPT_4O_MINI",
        api_key="test_key",
    )

    assert result.is_valid is False
    assert result.failed_stage == ValidationStage.AGENT_CREATION
    assert result.validation_stages[ValidationStage.MODEL_CREATION] is True


@pytest.mark.unit
@patch("app.component.model_validation.ModelFactory.create")
@patch("app.component.model_validation.ChatAgent")
def test_validation_model_call_failure(mock_chat_agent, mock_model_factory):
    """Test validation when model call fails."""
    mock_model = MagicMock()
    mock_model_factory.return_value = mock_model
    mock_agent = MagicMock()
    mock_agent.step.side_effect = Exception("Model call failed")
    mock_chat_agent.return_value = mock_agent

    result = validate_model_with_details(
        model_platform="OPENAI",
        model_type="GPT_4O_MINI",
        api_key="test_key",
    )

    assert result.is_valid is False
    assert result.failed_stage == ValidationStage.MODEL_CALL
    assert result.validation_stages[ValidationStage.AGENT_CREATION] is True


@pytest.mark.unit
@patch("app.component.model_validation.configure_meta_model_api_backend")
@patch("app.component.model_validation.ModelFactory.create")
@patch("app.component.model_validation.ChatAgent")
def test_validation_details_configures_meta_backend(
    mock_chat_agent, mock_model_factory, configure_meta_backend
):
    mock_model = MagicMock()
    mock_model_factory.return_value = mock_model
    mock_agent = MagicMock()
    mock_agent.step.side_effect = Exception("Test stop after model creation")
    mock_chat_agent.return_value = mock_agent

    validate_model_with_details(
        model_platform="openai-compatible-model",
        model_type="muse-spark-1.3",
        api_key="test_key",
        url="https://api.meta.ai/v1",
    )

    configure_meta_backend.assert_called_once_with(
        mock_model, "https://api.meta.ai/v1"
    )


@pytest.mark.unit
@patch("app.component.model_validation.ModelFactory.create")
@patch("app.component.model_validation.ChatAgent")
def test_validation_no_tool_calls(mock_chat_agent, mock_model_factory):
    """Test validation when model doesn't make tool calls."""
    mock_model = MagicMock()
    mock_model_factory.return_value = mock_model
    mock_agent = MagicMock()
    mock_response = MagicMock()
    mock_response.info = {"tool_calls": []}  # No tool calls
    mock_agent.step.return_value = mock_response
    mock_chat_agent.return_value = mock_agent

    result = validate_model_with_details(
        model_platform="OPENAI",
        model_type="GPT_4O_MINI",
        api_key="test_key",
    )

    assert result.is_valid is False
    assert result.is_tool_calls is False
    assert result.error_type == ValidationErrorType.TOOL_CALL_NOT_SUPPORTED
    assert result.failed_stage == ValidationStage.TOOL_CALL_EXECUTION
    assert result.validation_stages[ValidationStage.MODEL_CALL] is True


@pytest.mark.unit
@patch("app.component.model_validation.ModelFactory.create")
@patch("app.component.model_validation.ChatAgent")
def test_validation_tool_call_execution_failed(
    mock_chat_agent, mock_model_factory
):
    """Test validation when tool call execution fails."""
    mock_model = MagicMock()
    mock_model_factory.return_value = mock_model
    mock_agent = MagicMock()
    mock_response = MagicMock()
    tool_call = MagicMock()
    tool_call.result = "Wrong result"  # Wrong result
    mock_response.info = {"tool_calls": [tool_call]}
    mock_agent.step.return_value = mock_response
    mock_chat_agent.return_value = mock_agent

    result = validate_model_with_details(
        model_platform="OPENAI",
        model_type="GPT_4O_MINI",
        api_key="test_key",
    )

    assert result.is_valid is False
    assert result.is_tool_calls is False
    assert result.error_type == ValidationErrorType.TOOL_CALL_EXECUTION_FAILED
    assert result.failed_stage == ValidationStage.TOOL_CALL_EXECUTION


@pytest.mark.unit
@patch("app.component.model_validation.ModelFactory.create")
@patch("app.component.model_validation.ChatAgent")
def test_validation_success_with_tool_calls(
    mock_chat_agent, mock_model_factory
):
    """Test successful validation with tool calls."""
    mock_model = MagicMock()
    mock_model_factory.return_value = mock_model
    mock_agent = MagicMock()
    mock_response = MagicMock()
    tool_call = MagicMock()
    tool_call.result = EXPECTED_TOOL_RESULT  # Correct result
    mock_response.info = {"tool_calls": [tool_call]}
    mock_agent.step.return_value = mock_response
    mock_chat_agent.return_value = mock_agent

    result = validate_model_with_details(
        model_platform="OPENAI",
        model_type="GPT_4O_MINI",
        api_key="test_key",
    )

    assert result.is_valid is True
    assert result.is_tool_calls is True
    assert result.error_type is None
    assert result.failed_stage is None
    assert (
        result.validation_stages[ValidationStage.TOOL_CALL_EXECUTION] is True
    )
    assert ValidationStage.TOOL_CALL_EXECUTION in result.successful_stages


@pytest.mark.unit
@patch("app.component.model_validation.ModelFactory.create")
@patch("app.component.model_validation.ChatAgent")
def test_validation_diagnostic_info(mock_chat_agent, mock_model_factory):
    """Test that diagnostic info is properly populated."""
    mock_model = MagicMock()
    mock_model_factory.return_value = mock_model
    mock_agent = MagicMock()
    mock_response = MagicMock()
    tool_call = MagicMock()
    tool_call.result = EXPECTED_TOOL_RESULT
    mock_response.info = {"tool_calls": [tool_call]}
    mock_agent.step.return_value = mock_response
    mock_chat_agent.return_value = mock_agent

    result = validate_model_with_details(
        model_platform="OPENAI",
        model_type="GPT_4O_MINI",
        api_key="test_key",
    )

    assert "initialization" in result.diagnostic_info
    assert "model_creation" in result.diagnostic_info
    assert "agent_creation" in result.diagnostic_info
    assert result.model_response_info is not None
    assert result.tool_call_info is not None
    assert result.tool_call_info["execution_successful"] is True


@pytest.mark.unit
@pytest.mark.parametrize(
    ("caller_headers", "expected_headers"),
    [
        (None, {"x-goog-api-client": "eigent"}),
        (
            {"X-Other": "1"},
            {"X-Other": "1", "x-goog-api-client": "eigent"},
        ),
        (
            {"X-Goog-Api-Client": "custom/1.0"},
            {"X-Goog-Api-Client": "custom/1.0"},
        ),
    ],
)
@patch("app.component.model_validation.ModelFactory.create")
def test_validation_sends_gemini_client_header(
    mock_model_factory, caller_headers, expected_headers
):
    """Gemini validation identifies the client and keeps caller headers."""
    mock_model_factory.side_effect = ModelProcessingError("stop")
    kwargs = (
        {} if caller_headers is None else {"default_headers": caller_headers}
    )

    validate_model_with_details(
        model_platform="gemini",
        model_type="gemini-2.5-flash",
        api_key="test_key",
        **kwargs,
    )

    created = mock_model_factory.call_args.kwargs
    assert created["model_platform"] == "gemini"
    assert created["default_headers"] == expected_headers


@pytest.mark.unit
@patch("app.component.model_validation.ModelFactory.create")
def test_validation_does_not_send_gemini_client_header_to_other_providers(
    mock_model_factory,
):
    mock_model_factory.side_effect = ModelProcessingError("stop")

    validate_model_with_details(
        model_platform="openai",
        model_type="gpt-4o-mini",
        api_key="test_key",
    )

    assert "default_headers" not in mock_model_factory.call_args.kwargs
