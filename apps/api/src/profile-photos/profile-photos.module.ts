import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { ProfilePhotosController } from './profile-photos.controller.js';
import { ProfilePhotosService } from './profile-photos.service.js';
import { ProfilePhotoStorageService } from './profile-photo-storage.service.js';

@Module({
  imports: [AuthModule, AuthorizationModule],
  controllers: [ProfilePhotosController],
  providers: [ProfilePhotosService, ProfilePhotoStorageService],
})
export class ProfilePhotosModule {}
