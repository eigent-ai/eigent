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
"""Identity check shared by the CLI and the local health endpoint."""

import hmac

CHALLENGE_HEADER = "X-Eigent-CLI-Challenge"
PROOF_HEADER = "X-Eigent-CLI-Proof"


def instance_proof(token: str, challenge: str, pid: int, port: int) -> str:
    """Bind a fresh challenge to this process and its listening socket."""
    message = f"eigent-cli-discovery-v1:{pid}:{port}:{challenge}"
    return hmac.digest(token.encode(), message.encode("ascii"), "sha256").hex()
