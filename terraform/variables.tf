variable "aws_region" {
  description = "AWS region for provisioning Railway CI/CD EC2 instances"
  type        = string
  default     = "ap-south-1"
}

variable "instance_type" {
  description = "EC2 instance type for Master and Worker nodes"
  type        = string
  default     = "t2.large"
}

variable "volume_size" {
  description = "Root EBS volume size in GB"
  type        = number
  default     = 29
}

variable "ami_id" {
  description = "Optional AMI ID (defaults to latest Ubuntu 22.04 LTS)"
  type        = string
  default     = ""
}

variable "key_name" {
  description = "Name of the AWS EC2 key pair"
  type        = string
  default     = "railway-cicd-key"
}

variable "public_key_path" {
  description = "Path to local SSH public key file (auto-generates PEM key if not found)"
  type        = string
  default     = "~/.ssh/railway_cicd.pub"
}

variable "ssh_allowed_cidr" {
  description = "CIDR block(s) allowed to SSH into Master and Worker (override with your IP/32 for tighter security)"
  type        = list(string)
  default     = ["0.0.0.0/0"]
}
