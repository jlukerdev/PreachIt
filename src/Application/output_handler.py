"""
Output handler utility for formatting and sending messages.
Provides consistent output formatting for both CLI and Electron app environments.
"""

import json
import sys


class OutputHandler:
    """Handles output formatting for CLI and Electron app environments."""
    
    def __init__(self, is_running_as_app: bool = False):
        """
        Initialize the output handler.
        
        Args:
            is_running_as_app: Whether running as Electron app
        """
        self._is_running_as_app = is_running_as_app
    
    @property
    def IsRunningAsApp(self) -> bool:
        """Get whether running as Electron app."""
        return self._is_running_as_app
    
    @IsRunningAsApp.setter
    def IsRunningAsApp(self, value: bool):
        """Set whether running as Electron app."""
        self._is_running_as_app = value
    
    def send(self, message: str, output_type: str = "log", level: str = "info"):
        """
        Send output message, formatted appropriately based on environment.
        
        When running as Electron app: sends JSON formatted message
        Otherwise: sends plain text output
        Always flushes stdout immediately.
        
        Args:
            message: The message to output
            output_type: Type of output (default: "log")
            level: Log level (default: "info", can be "trace", "warning", "error")
        """
        if self._is_running_as_app:
            output = json.dumps({
                "type": output_type,
                "level": level,
                "payload": message
            })
            print(output)
            sys.stdout.flush()
        else:
            print(message)
